-- A kick-all that happened during verification wins over a late session write.
if (redis.call("GET", KEYS[3]) or "0") ~= ARGV[5] then
    return 0
end

-- Removing just the QR approver does not advance the generation. Its session must still exist at issuance.
if KEYS[4] and redis.call("EXISTS", KEYS[4]) == 0 then
    return -1
end

if ARGV[6] then
    local stored = redis.call("GET", KEYS[1])
    if stored ~= ARGV[6] then
        return stored or 0
    end
end

redis.call("SET", KEYS[1], ARGV[2], "EX", ARGV[3])
redis.call("SADD", KEYS[2], ARGV[1])
-- A shorter policy or a restricted login must not strand an older, longer-lived session outside its index.
if redis.call("TTL", KEYS[2]) <= tonumber(ARGV[4]) then
    redis.call("EXPIRE", KEYS[2], ARGV[4])
end
return 1
