import { createRedisScriptRunner } from '@kikiutils/shared/redis/script-runner';
import {
    describe,
    it,
    vi,
} from 'vitest';

type Send = Parameters<typeof createRedisScriptRunner>[0]['send'];

describe.concurrent('redis script runner', () => {
    it('should share one script load between concurrent callers', async ({ expect }) => {
        let loaded = false;
        const send = vi.fn<Send>(async (command) => {
            if (command === 'SCRIPT') {
                await new Promise<void>((resolve) => {
                    queueMicrotask(resolve);
                });

                loaded = true;
                return 'sha';
            }

            if (!loaded) throw new Error('NOSCRIPT No matching script');
            return 1;
        });

        const execute = createRedisScriptRunner({ send }, 'return 1');

        await expect(
            Promise.all([
                execute([], []),
                execute([], []),
            ]),
        ).resolves.toEqual([
            1,
            1,
        ]);

        expect(send.mock.calls.filter(([command]) => command === 'SCRIPT')).toHaveLength(1);
    });

    it('should retry one additional script reload across a failover window', async ({ expect }) => {
        const send = vi.fn<Send>()
            .mockRejectedValueOnce(new Error('NOSCRIPT first failover'))
            .mockResolvedValueOnce('sha')
            .mockRejectedValueOnce(new Error('NOSCRIPT second failover'))
            .mockResolvedValueOnce('sha')
            .mockResolvedValueOnce(1);

        const execute = createRedisScriptRunner({ send }, 'return 1');

        await expect(execute([], [])).resolves.toBe(1);
        expect(send.mock.calls.map(([command]) => command)).toEqual([
            'EVALSHA',
            'SCRIPT',
            'EVALSHA',
            'SCRIPT',
            'EVALSHA',
        ]);
    });

    it('should stop retrying after two script reloads', async ({ expect }) => {
        const finalError = new Error('NOSCRIPT final failover');
        const send = vi.fn<Send>()
            .mockRejectedValueOnce(new Error('NOSCRIPT first failover'))
            .mockResolvedValueOnce('sha')
            .mockRejectedValueOnce(new Error('NOSCRIPT second failover'))
            .mockResolvedValueOnce('sha')
            .mockRejectedValueOnce(finalError);

        const execute = createRedisScriptRunner({ send }, 'return 1');

        await expect(execute([], [])).rejects.toBe(finalError);
        expect(send.mock.calls.map(([command]) => command)).toEqual([
            'EVALSHA',
            'SCRIPT',
            'EVALSHA',
            'SCRIPT',
            'EVALSHA',
        ]);
    });

    it('should not reload for errors only containing NOSCRIPT in their text', async ({ expect }) => {
        const error = new Error('ERR Lua failure mentioning NOSCRIPT');
        const send = vi.fn<Send>().mockRejectedValue(error);
        const execute = createRedisScriptRunner({ send }, 'return 1');

        await expect(execute([], [])).rejects.toBe(error);
        expect(send).toHaveBeenCalledTimes(1);
    });

    it('should preserve Redis errors unrelated to missing scripts', async ({ expect }) => {
        const error = new Error('Redis unavailable');
        const execute = createRedisScriptRunner({ send: vi.fn<Send>().mockRejectedValue(error) }, 'return 1');

        await expect(execute([], [])).rejects.toBe(error);
    });
});
