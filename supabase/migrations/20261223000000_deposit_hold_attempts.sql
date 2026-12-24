-- Track how many times we've tried to place the deposit hold.
-- Lets the settle sweeps retry up to 3 times without duplicating the
-- first attempt (each attempt uses a Stripe idempotency key that includes
-- the count, so a stale retry can't double-charge).
alter table trips
  add column if not exists deposit_hold_attempts integer not null default 0;
