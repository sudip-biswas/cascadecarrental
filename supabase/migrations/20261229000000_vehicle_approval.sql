-- Brief 53 Part 2: manual approval gate for new host listings.
--
-- approved_at IS NULL  → pending Cascade review (never shown to guests)
-- approved_at IS NOT NULL → approved; subject only to host's own listed/unlisted toggle
--
-- Backfill strategy: every vehicle that existed before this gate went live is
-- pre-approved (they were already reviewed / part of the fleet).  Suspended cars
-- are excluded so the check constraint can't be violated during this UPDATE.

alter table vehicles
  add column if not exists approved_at timestamptz;

-- Pre-approve every currently non-suspended vehicle.
update vehicles
  set approved_at = now()
  where approved_at is null
    and status != 'suspended';

-- Enforce at the DB layer: only approved vehicles can be listed.
alter table vehicles
  drop constraint if exists vehicles_approved_before_listed;

alter table vehicles
  add constraint vehicles_approved_before_listed
  check (status != 'listed' or approved_at is not null);

-- Make the new column readable by the public roles.
-- (vehicles uses a column-level grant model; RLS already restricts which rows)
grant select (approved_at) on public.vehicles to anon;
grant select (approved_at) on public.vehicles to authenticated;
