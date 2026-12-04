-- Only a reset token from the current generation may kick sessions and start a password change.
if (redis.call("GET", KEYS[1]) or "0") ~= ARGV[1] then
    return 0
end
return redis.call("INCR", KEYS[1])
