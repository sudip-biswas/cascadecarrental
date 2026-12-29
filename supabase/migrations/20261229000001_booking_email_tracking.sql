-- Brief 34 addendum: two independent additions.
--
-- 1. confirmation_email_sent_at: tracks when the booking-confirmed emails
--    (guest + host) were dispatched, so the checkout API and the Stripe webhook
--    can dedup without sending twice on the same booking.
--
-- 2. user_id_by_email(): a security-definer helper that lets the service role
--    look up an auth.users row by email without scanning the entire table.
--    Replaces the listUsers({ perPage: 1000 }) pattern in checkout and inquiry.

-- ── 1. Dedup column ──────────────────────────────────────────────────────────

alter table trips
  add column if not exists confirmation_email_sent_at timestamptz;

-- ── 2. Email-lookup helper ───────────────────────────────────────────────────

create or replace function public.user_id_by_email(p_email text)
returns uuid
language sql
security definer
set search_path = ''
as $$
  select id
    from auth.users
   where lower(email) = lower(p_email)
   limit 1;
$$;

-- Only the service role (admin client) needs this.
grant execute on function public.user_id_by_email(text) to service_role;
