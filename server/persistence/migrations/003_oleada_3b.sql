-- Shalendar PostgreSQL Migration (003_oleada_3b.sql)
-- Non-destructive & backward-compatible schema upgrade for Oleada 3B:
--  - P1: Per-(date, slot) poll options and votes + nullable confirmed_slot on plans.
--  - S3: Hashed participant tokens (participant_token_hash) + O(1) lookup index.

ALTER TABLE plans
  ADD COLUMN IF NOT EXISTS confirmed_slot TEXT;

ALTER TABLE plans
  DROP CONSTRAINT IF EXISTS plans_confirmed_slot_check;

ALTER TABLE plans
  ADD CONSTRAINT plans_confirmed_slot_check
  CHECK (
    confirmed_slot IS NULL OR
    confirmed_slot IN ('morning', 'afternoon', 'evening', 'breakfast', 'lunch', 'snack', 'dinner')
  );

ALTER TABLE poll_options
  ADD COLUMN IF NOT EXISTS slot TEXT NOT NULL DEFAULT 'all';

ALTER TABLE poll_options
  DROP CONSTRAINT IF EXISTS poll_options_slot_check;

ALTER TABLE poll_options
  ADD CONSTRAINT poll_options_slot_check
  CHECK (slot IN ('all', 'morning', 'afternoon', 'evening', 'breakfast', 'lunch', 'snack', 'dinner'));

ALTER TABLE poll_options
  DROP CONSTRAINT IF EXISTS poll_options_pkey;

ALTER TABLE poll_options
  ADD PRIMARY KEY (plan_id, date, slot);

ALTER TABLE votes
  ADD COLUMN IF NOT EXISTS slot TEXT NOT NULL DEFAULT 'all';

ALTER TABLE votes
  DROP CONSTRAINT IF EXISTS votes_slot_check;

ALTER TABLE votes
  ADD CONSTRAINT votes_slot_check
  CHECK (slot IN ('all', 'morning', 'afternoon', 'evening', 'breakfast', 'lunch', 'snack', 'dinner'));

ALTER TABLE votes
  DROP CONSTRAINT IF EXISTS votes_pkey;

ALTER TABLE votes
  ADD PRIMARY KEY (plan_id, participant_id, date, slot);

ALTER TABLE participants
  ADD COLUMN IF NOT EXISTS participant_token_hash TEXT;

ALTER TABLE participants
  ALTER COLUMN participant_token SET DEFAULT '';

ALTER TABLE participants
  ALTER COLUMN participant_token DROP NOT NULL;

CREATE INDEX IF NOT EXISTS idx_participants_plan_token_hash
  ON participants (plan_id, participant_token_hash);

-- Backfill the SHA-256 hex hash (same as hashToken() in server/persistence/security.ts) for
-- legacy rows so every lookup goes through the index above. The plaintext column is left
-- untouched on purpose: non-destructive, and a rollback to v2 code keeps authenticating.
UPDATE participants
SET participant_token_hash = encode(sha256(convert_to(btrim(participant_token), 'UTF8')), 'hex')
WHERE (participant_token_hash IS NULL OR participant_token_hash = '')
  AND participant_token IS NOT NULL
  AND participant_token <> '';
