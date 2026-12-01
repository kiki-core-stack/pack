import { WsIoClient } from 'ws.io-client';
import type {
    DefaultEventsMap,
    EventsMap,
} from 'ws.io-client/types';
import type { WsIoClientConfig } from 'ws.io-client/types/config';

export function createWsIoClient<
    ToServerEvents extends EventsMap<ToServerEvents> = DefaultEventsMap,
    ToClientEvents extends EventsMap<ToClientEvents> = DefaultEventsMap,
>(url: string, config?: WsIoClientConfig<ToServerEvents, ToClientEvents>) {
    return new WsIoClient<ToServerEvents, ToClientEvents>(
        url,
        {
            reconnectDelay: 125,
            ...config,
        },
    );
}
