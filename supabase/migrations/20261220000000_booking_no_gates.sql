-- Brief 28: booking is never blocked by missing info.
-- Adds per-trip flags so ops can see what was collected at checkout,
-- and an access_token so anonymous guests can reach their trip page.

ALTER TABLE trips
  ADD COLUMN IF NOT EXISTS access_token         TEXT UNIQUE DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS booked_without_email BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS booked_without_dob   BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS pickup_defaulted     BOOLEAN NOT NULL DEFAULT FALSE;
