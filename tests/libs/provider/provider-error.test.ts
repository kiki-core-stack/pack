import { inspect } from 'node:util';

import { AxiosError } from 'axios';
import type { InternalAxiosRequestConfig } from 'axios';
import {
    describe,
    it,
} from 'vitest';

import { ProviderError } from '../../../src/libs/provider/errors/provider-error';
import { createProviderErrorFromHttpError } from '../../../src/libs/provider/http-error';

function createAxiosError(status: number) {
    const config = {
        data: 'password=form-secret&username=user',
        headers: { authorization: 'Basic header-secret' },
        method: 'post',
        url: '/send',
    } as unknown as InternalAxiosRequestConfig;

    return new AxiosError(
        `Request failed with status code ${status}`,
        'ERR_BAD_REQUEST',
        config,
        {},
        {
            config,
            data: '',
            headers: {},
            status,
            statusText: '',
        },
    );
}

describe.concurrent('ProviderError', () => {
    it('keeps request credentials of an Axios cause out of the inspected error', ({ expect }) => {
        const inspected = inspect(createProviderErrorFromHttpError(createAxiosError(429)), { depth: Infinity });
        expect(inspected).not.toContain('form-secret');
        expect(inspected).not.toContain('header-secret');
    });

    it('keeps the code, status and message of an Axios cause', ({ expect }) => {
        const error = new ProviderError(
            'send failed',
            {
                cause: createAxiosError(503),
                outcome: 'unknown',
            },
        );

        expect(error.cause).toMatchObject({
            code: 'ERR_BAD_REQUEST',
            message: 'Request failed with status code 503',
            name: 'AxiosError',
            status: 503,
        });
    });

    it('passes other causes through unchanged', ({ expect }) => {
        const cause = new Error('smtp rejected');
        expect(new ProviderError(
            'send failed',
            {
                cause,
                outcome: 'not-accepted',
            },
        ).cause).toBe(cause);
    });
});
