-- CONNECT-B1 — authorized message search foundation.
--
-- The indexed expression and the future CONNECT-B4 query expression must stay
-- textually identical:
--
--   to_tsvector('simple', "body") @@ websearch_to_tsquery('simple', $1)
--
-- `simple` is used deliberately: Operix messages are multi-language, so no
-- English stemming or stop-word removal is applied. Changing the configuration
-- requires a new migration that rebuilds this index.
CREATE INDEX "chat_message_body_fts_idx"
ON "chat_message"
USING GIN (to_tsvector('simple', "body"));
