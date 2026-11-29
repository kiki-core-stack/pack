import {
    describe,
    it,
} from 'vitest';

import * as z from '../../../src/libs/zod';

describe.concurrent('coerceBooleanStrict', () => {
    describe.concurrent('valid boolean coercions', () => {
        it('should accept boolean true', ({ expect }) => {
            const schema = z.coerceBooleanStrict();

            const result = schema.safeParse(true);
            expect(result.success).toBe(true);
            expect(result.data).toBe(true);
        });

        it('should accept boolean false', ({ expect }) => {
            const schema = z.coerceBooleanStrict();

            const result = schema.safeParse(false);
            expect(result.success).toBe(true);
            expect(result.data).toBe(false);
        });

        it('should coerce string "true" to boolean true', ({ expect }) => {
            const schema = z.coerceBooleanStrict();

            const result = schema.safeParse('true');
            expect(result.success).toBe(true);
            expect(result.data).toBe(true);
        });

        it('should coerce string "false" to boolean false', ({ expect }) => {
            const schema = z.coerceBooleanStrict();

            const result = schema.safeParse('false');
            expect(result.success).toBe(true);
            expect(result.data).toBe(false);
        });
    });

    describe.concurrent('invalid inputs', () => {
        it.for<{ description: string; input: unknown; received: string }>([
            {
                description: 'string "TRUE" (uppercase)',
                input: 'TRUE',
                received: 'string',
            },
            {
                description: 'string "FALSE" (uppercase)',
                input: 'FALSE',
                received: 'string',
            },
            {
                description: 'string "True" (mixed case)',
                input: 'True',
                received: 'string',
            },
            {
                description: 'string "False" (mixed case)',
                input: 'False',
                received: 'string',
            },
            {
                description: 'number 1',
                input: 1,
                received: 'number',
            },
            {
                description: 'number 0',
                input: 0,
                received: 'number',
            },
            {
                description: 'string "1"',
                input: '1',
                received: 'string',
            },
            {
                description: 'string "0"',
                input: '0',
                received: 'string',
            },
            {
                description: 'string "yes"',
                input: 'yes',
                received: 'string',
            },
            {
                description: 'string "no"',
                input: 'no',
                received: 'string',
            },
            {
                description: 'empty string',
                input: '',
                received: 'string',
            },
            {
                description: 'null',
                input: null,
                received: 'null',
            },
            {
                description: 'undefined',
                input: undefined,
                received: 'undefined',
            },
            {
                description: 'object',
                input: {},
                received: 'object',
            },
            {
                description: 'array',
                input: [],
                received: 'array',
            },
            {
                description: 'string with spaces "true "',
                input: 'true ',
                received: 'string',
            },
            {
                description: 'string with spaces " false"',
                input: ' false',
                received: 'string',
            },
        ])('should reject $description', ({ input, received }, { expect }) => {
            const schema = z.coerceBooleanStrict();

            const result = schema.safeParse(input);
            expect(result.success).toBe(false);
            expect(result.error?.issues[0]).toMatchObject({
                code: 'invalid_type',
                expected: 'boolean',
                message: `Invalid input: expected boolean, received ${received}`,
            });
        });
    });

    describe.concurrent('integration with Zod methods', () => {
        it('should work with optional()', ({ expect }) => {
            const schema = z.coerceBooleanStrict().optional();

            const result = schema.safeParse(undefined);
            expect(result.success).toBe(true);
            expect(result.data).toBeUndefined();
        });

        it('should work with nullable()', ({ expect }) => {
            const schema = z.coerceBooleanStrict().nullable();

            const result = schema.safeParse(null);
            expect(result.success).toBe(true);
            expect(result.data).toBeNull();
        });

        it('should work with default()', ({ expect }) => {
            const schema = z.coerceBooleanStrict().default(true);

            const result = schema.safeParse(undefined);
            expect(result.success).toBe(true);
            expect(result.data).toBe(true);
        });

        it('should work in object schema', ({ expect }) => {
            const schema = z.object({
                enabled: z.coerceBooleanStrict(),
                isActive: z.coerceBooleanStrict(),
            });

            const result = schema.safeParse({
                enabled: false,
                isActive: 'true',
            });

            expect(result.success).toBe(true);
            expect(result.data).toEqual({
                enabled: false,
                isActive: true,
            });
        });

        it('should work in array schema', ({ expect }) => {
            const schema = z.array(z.coerceBooleanStrict());

            const result = schema.safeParse([
                true,
                'false',
                'true',
                false,
            ]);

            expect(result.success).toBe(true);
            expect(result.data).toEqual([
                true,
                false,
                true,
                false,
            ]);
        });
    });

    describe.concurrent('edge cases', () => {
        it('should handle boolean objects created with Boolean constructor', ({ expect }) => {
            const schema = z.coerceBooleanStrict();
            // eslint-disable-next-line no-new-wrappers, unicorn/new-for-builtins -- Tests rejection of a Boolean wrapper object.
            const booleanObject = new Boolean(true);

            const result = schema.safeParse(booleanObject);
            expect(result.success).toBe(false);
            expect(result.error?.issues[0]).toMatchObject({
                code: 'invalid_type',
                expected: 'boolean',
                message: 'Invalid input: expected boolean, received Boolean',
            });
        });

        it('should maintain strict equality for coerced values', ({ expect }) => {
            const schema = z.coerceBooleanStrict();

            const trueResult = schema.safeParse('true');
            expect(trueResult.success).toBe(true);
            expect(trueResult.data === true).toBe(true);

            const falseResult = schema.safeParse('false');
            expect(falseResult.success).toBe(true);
            expect(falseResult.data === false).toBe(true);
        });
    });
});
