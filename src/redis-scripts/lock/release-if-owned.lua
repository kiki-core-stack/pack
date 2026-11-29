-- Releases the lock only if the token matches, so a new lock acquired by another executor after expiry is not deleted.
if redis.call("GET", KEYS[1]) == ARGV[1] then
    return redis.call("DEL", KEYS[1])
end

return 0
