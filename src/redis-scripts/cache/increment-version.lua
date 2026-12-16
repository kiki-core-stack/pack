-- A positive ARGV[1] (TTL in ms) keeps per-entry versions from accumulating forever.
local version = redis.call("INCR", KEYS[1])
local ttl = tonumber(ARGV[1])
if ttl > 0 then
    redis.call("PEXPIRE", KEYS[1], ttl)
end

return version
