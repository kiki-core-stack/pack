import {
    describe,
    it,
} from 'vitest';

import * as z from '../../../src/libs/zod';

describe.concurrent('coerceBooleanStrict', () => {
    it.for([
        [
            true,
            true,
        ],
        [
            false,
            false,
        ],
        [
            'true',
            true,
        ],
        [
            'false',
            false,
        ],
    ] as const)('should parse %j as %j', ([input, expected], { expect }) => {
        expect(z.coerceBooleanStrict().safeParse(input).data).toBe(expected);
    });

    it.for<unknown>([
        'TRUE',
        'False',
        'true ',
        ' false',
        '1',
        '0',
        'yes',
        '',
        1,
        0,
        null,
        undefined,
    ])('should reject %j', (input, { expect }) => {
        const result = z.coerceBooleanStrict().safeParse(input);

        expect(result.success).toBe(false);
        expect(result.error?.issues[0]).toMatchObject({
            code: 'invalid_type',
            expected: 'boolean',
        });
    });
});
