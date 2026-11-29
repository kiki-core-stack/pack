import type * as WsIoEventNames from '../constants/ws.io-event-names';

// eslint-disable-next-line ts/no-namespace -- Type-only namespace so consumers reference each app's event map as `WsIoEvents.ToX`.
export namespace WsIoEvents {
    export interface ToAdminFrontend {
        [WsIoEventNames.ToAdminFrontend.ForceLogout]: () => void;
    }

    export interface ToBackend {}

    export interface ToManagementBackend {}

    export interface ToOpsWorkersTs {}

    export interface ToServer {
        /**
         * A session was kicked (the realm's `onSessionsRevoked`); ws.io-server drops the connections bound to those
         * sessions.
         */
        [WsIoEventNames.ToServer.AuthSessionsRevoked]: (
            realm: string,
            principalId: string,
            sessionIds: string[],
        ) => void;
    }

    export interface ToServicesBackend {}
}
