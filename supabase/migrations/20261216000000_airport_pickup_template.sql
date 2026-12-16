-- Airport pickup options: sent immediately after every booking so the guest
-- can choose their preferred pickup spot.
--
-- Creates one template per host that owns at least one vehicle.
-- Idempotent: NOT EXISTS on (host_id, name) means re-running adds nothing.
--
-- offset_minutes = 0: there is no frequent dispatcher — the Vercel cron runs
-- once a day, and messages otherwise post only on page loads or the booking
-- event itself (syncTripMessagesLater with sendDue:true). Offset 0 is due at
-- approval and posts immediately in that same booking-event pass.
--
-- trip_type = 'all': checkout defaults to the car's own spot
-- (pickup_spot_kind='car'), which matchesTripType excludes from both
-- airport_delivery and any_delivery. 'all' is the only value that reaches the
-- standard SeaTac booking. Sudip's decision (Dec 16, 2026).

insert into public.message_templates
  (host_id, name, body, event, offset_minutes, direction, trip_type, vehicle_ids, active)
select distinct
  v.host_id,
  'Airport pickup options',
  $$Thanks for booking with us! Here are the airport pickup options we offer — we pick these for convenience and cost, and from what past guests have liked best:

DoubleTree by Hilton Seattle Airport (Recommended)
We have a parking agreement with this hotel, so it's our smoothest option. It's about a 10-minute walk from the terminal, and the hotel also runs a free airport shuttle.
18740 International Blvd, Seattle, WA 98188

Country Inn & Suites by Radisson, SeaTac
About a 15-minute walk from the airport. After-hours pickup and drop-off are available here too.
3100 S 192nd St, Seattle, WA 98188

Tukwila International Boulevard Light Rail Station
Just one Link light rail stop from the airport. From the terminal, follow signs for ground transportation, cross the skybridge into the parking garage, and follow the signs for the Link station.

SeaTac YMCA Parking Lot
A short Uber, Lyft, or bus ride from the airport.
3595 S 188th St, SeaTac, WA 98188

Other nearby hotels
Crowne Plaza, Comfort Inn, SureStay, and Red Roof Inn also work — all run free airport shuttles.

All of these are free for you. Just reply with the number you'd like — we'll park the car there and send you the exact spot and lockbox code before you land. Drop-off is at the same spot unless we arrange otherwise.

Thanks again, and message us anytime if you have questions!$$,
  'booked',
  0,
  'after',
  'all',
  null::uuid[],
  true
from public.vehicles v
where not exists (
  select 1 from public.message_templates t
  where t.host_id = v.host_id and t.name = 'Airport pickup options'
);
