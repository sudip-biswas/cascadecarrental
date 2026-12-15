-- Remove the 90-day trip-length cap from every existing vehicle.
-- max_trip_days = 0 is the codebase convention for "No limit".
-- Also update the column default so new listings start with No limit.
--
-- After running, verify on any host Rules page:
--   - "Trip length" shows "1 day – No limit" (not "1 to 90 days")
-- And as a guest, selecting > 90 days on any car page reaches checkout
-- with a priced total and no "That trip is too long" error.

update public.vehicles set max_trip_days = 0;

alter table public.vehicles alter column max_trip_days set default 0;
