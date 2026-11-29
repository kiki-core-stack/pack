-- Increments the cache version; when ARGV[1] is greater than 0, also sets a millisecond TTL so per-entry versions do
-- not accumulate forever.
local version = redis.call("INCR", KEYS[1])
local ttl = tonumber(ARGV[1])
if ttl > 0 then
    redis.call("PEXPIRE", KEYS[1], ttl)
end

return version
