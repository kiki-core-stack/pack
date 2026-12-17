import axios from 'axios';
import { HttpProxyAgent } from 'http-proxy-agent';
import { HttpsProxyAgent } from 'https-proxy-agent';

interface ProviderHttpClientOptions {
    apiProxyUrl?: string | undefined;
    baseURL?: string;
}

/**
 * No default timeout; providers that need one set it per request or on `axiosInstance.defaults`.
 */
export function createProviderHttpClient({
    apiProxyUrl,
    baseURL,
}: ProviderHttpClientOptions) {
    const httpAgent = apiProxyUrl ? new HttpProxyAgent(apiProxyUrl) : undefined;
    const httpsAgent = apiProxyUrl ? new HttpsProxyAgent(apiProxyUrl) : undefined;
    return {
        axiosInstance: axios.create({
            ...baseURL === undefined ? {} : { baseURL },
            ...httpAgent ? { httpAgent } : {},
            ...httpsAgent ? { httpsAgent } : {},
            proxy: false,
        }),
        close() {
            httpAgent?.destroy();
            httpsAgent?.destroy();
        },
    };
}
