-- Guest-facing display name for host accounts.
-- When set, this overrides full_name on all guest-facing surfaces.
-- Data step (run once after applying this migration):
--   update profiles set display_name = 'Cascade Car Rental'
--   where id = (select id from profiles where full_name = 'Sudip Biswas' limit 1);
-- If the match is ambiguous, key off the auth email instead:
--   update profiles set display_name = 'Cascade Car Rental'
--   where id = (select id from auth.users where email = 'sudipid@gmail.com');

alter table profiles add column if not exists display_name text;
