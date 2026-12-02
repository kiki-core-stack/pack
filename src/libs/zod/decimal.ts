import { PrecisionNumber } from '@kikiutils/shared/classes/precision-number';
import type { PrecisionNumberValue } from '@kikiutils/shared/classes/precision-number';
import * as z from 'zod';

import { packLocaleCatalogs } from '../../i18n/catalogs';

import { i18nIssue } from './i18n';

export interface DecimalStringOptions {
    /** Inclusive upper bound. */
    max?: PrecisionNumberValue;
    /** @defaultValue 2 */
    maxDecimalPlaces?: number;
    sign?: 'nonNegative' | 'nonZero' | 'positive';
}

/**
 * Plain decimal string, output as `PrecisionNumber#value` (fixed to `maxDecimalPlaces`). Exponent, hex, and `Infinity`
 * notations and extra decimal places, even trailing zeros, fail the pattern instead of being rounded, so the pattern
 * in the API docs is the whole format rule.
 */
export function decimalString({
    max,
    maxDecimalPlaces = 2,
    sign,
}: DecimalStringOptions = {}) {
    const fraction = maxDecimalPlaces > 0 ? `(?:\\.\\d{1,${maxDecimalPlaces}})?` : '';
    const leadingDotFraction = maxDecimalPlaces > 0 ? `|\\.\\d{1,${maxDecimalPlaces}}` : '';
    const pattern = new RegExp(`^[+-]?(?:\\d+${fraction}${leadingDotFraction})$`);
    const maxValue = max === undefined ? undefined : new PrecisionNumber(max, maxDecimalPlaces);
    return z
        .string()
        .trim()
        .regex(pattern)
        .transform((value, ctx) => {
            const number = PrecisionNumber.tryFrom(value, maxDecimalPlaces);
            if (!number) {
                // Only values beyond PrecisionNumber's magnitude limit get here.
                ctx.issues.push({
                    code: 'custom',
                    input: value,
                    message: 'Decimal value out of range',
                });

                return z.NEVER;
            }

            if (sign === 'nonZero') {
                if (number.isZero()) {
                    ctx.issues.push({
                        code: 'custom',
                        input: value,
                        message: 'Must not be 0',
                        ...i18nIssue(packLocaleCatalogs, (messages) => messages.validation.common.nonZero),
                    });
                }
            } else if (sign && (sign === 'positive' ? !number.isPositive() || number.isZero() : number.isNegative())) {
                ctx.issues.push({
                    code: 'too_small',
                    inclusive: sign === 'nonNegative',
                    input: value,
                    minimum: 0,
                    origin: 'number',
                });
            }

            if (maxValue && number.gt(maxValue)) {
                ctx.issues.push({
                    code: 'too_big',
                    inclusive: true,
                    input: value,
                    maximum: maxValue.toNumber(),
                    origin: 'number',
                });
            }

            return number.value;
        });
}
