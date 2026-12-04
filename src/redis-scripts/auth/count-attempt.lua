-- Counting and setting the fixed window must succeed together, even if the client disconnects.
local count = redis.call("INCR", KEYS[1])
redis.call("EXPIRE", KEYS[1], ARGV[1], "NX")
if not KEYS[2] then
    return count
end

-- Resending replaces the code. Count, verify and consume the same issuance in one operation.
if count > tonumber(ARGV[2]) then
    redis.call("DEL", KEYS[2])
    return count
end

local stored = redis.call("GET", KEYS[2])
if stored then
    -- Both digests are SHA-256 hex. Compare every byte regardless of where they differ.
    local difference = 0
    for i = 1, #ARGV[3] do
        difference = bit.bor(difference, bit.bxor(string.byte(stored, i), string.byte(ARGV[3], i)))
    end
    if difference == 0 then
        redis.call("DEL", KEYS[1], KEYS[2])
        return 0
    end
end

return count
