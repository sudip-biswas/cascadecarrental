-- Brief: Automated Google review ask at trip end.
-- Adds two dedup stamps to trips so each guest gets at most one in-thread ask
-- and at most one follow-up email, ever, regardless of how many times settle() runs.

ALTER TABLE trips
  ADD COLUMN IF NOT EXISTS google_review_asked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS google_review_reminder_sent_at TIMESTAMPTZ;
