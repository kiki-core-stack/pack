import { projectRedisKeyPrefix } from '../../../constants';

export function authRedisKey(realmName: string, ...parts: Array<number | string>) {
    return `${projectRedisKeyPrefix}:auth:${realmName}:${parts.join(':')}`;
}
