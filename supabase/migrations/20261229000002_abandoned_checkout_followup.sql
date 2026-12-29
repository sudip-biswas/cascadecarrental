-- Brief 51: abandoned-checkout follow-up email.
--
-- followup_sent_at: stamps when the one-time re-engagement email was sent to a
-- guest whose checkout was abandoned (cancelled_guest + "Checkout not finished").
-- The sweep in settle() checks IS NULL before sending and stamps before firing
-- the email, so concurrent runs never send twice.

alter table trips
  add column if not exists followup_sent_at timestamptz;
