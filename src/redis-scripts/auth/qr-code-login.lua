-- The request is the expiry boundary for both deciding and claiming.
if redis.call("EXISTS", KEYS[1]) == 0 then
    return false
end

if ARGV[1] then
    return redis.call("SET", KEYS[2], ARGV[1], "EX", ARGV[2], "NX")
end

local decision = redis.call("GETDEL", KEYS[2])
if not decision then
    return ""
end
redis.call("DEL", KEYS[1])
return decision
