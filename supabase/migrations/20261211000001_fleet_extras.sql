-- Standard extras loaded onto every Cascade vehicle.
-- Idempotent: skips any car that already has an extra with the same name,
-- so it's safe to re-run and safe against partial failures.
--
-- After running, verify on any car page + checkout:
--   - 5 extras appear with the correct names, descriptions, and prices
--   - Selecting "Unlimited distance" lifts the 200 mi/day cap in the trip rules
--   - Selecting any extra updates the checkout total (and shows in the receipt)
--
-- Tier 2 (kayak, camping gear, tent) is commented out — uncomment once the
-- gear is physically stocked at the pickup hub.

insert into public.vehicle_extras (vehicle_id, name, description, price_cents, per, max_quantity, unlimited_miles, position)
select v.id, e.name, e.description, e.price_cents, e.per, e.max_quantity, e.unlimited_miles, e.position
from public.vehicles v
cross join (values
  ('Child safety seat',  'A child safety seat ready in the car. Tell us your child''s age and weight in the trip messages and we''ll fit the right size.', 1500, 'trip', 3, false, 1),
  ('Booster seat',       'A booster seat for older kids, ready in the car at pickup.',                                                                      1000, 'trip', 3, false, 2),
  ('Cooler',             'Coolers of different sizes — handy for road trips, beach days, and picnics.',                                                     1000, 'trip', 3, false, 3),
  ('Prepaid refuel',     'Return the car at any fuel level and skip the gas station. Price includes up to a full tank of gas.',                             4500, 'trip', 1, false, 4),
  ('Unlimited distance', 'Drive as far as you like — no 200-miles-per-day limit and no per-mile charges.',                                                  2000, 'day',  1, true,  5)
  -- Tier 2 — uncomment when gear is stocked:
  -- , ('Camping gear', 'A bundle of camping basics for Pacific Northwest trips. Ask in the trip messages for the current list.', 3000, 'trip', 3, false, 6)
  -- , ('Camping tent', 'A camping tent, ready in the car at pickup.',                                                           1500, 'trip', 3, false, 7)
  -- , ('Kayak',        'A kayak for your trip. Tell us your plans in the trip messages so we can have it ready.',               1500, 'trip', 3, false, 8)
) as e(name, description, price_cents, per, max_quantity, unlimited_miles, position)
where not exists (
  select 1 from public.vehicle_extras x where x.vehicle_id = v.id and x.name = e.name
);
