-- Tag fleet vehicles with the 'All-wheel drive' feature.
--
-- The feature value must match vehicle_features.feature exactly —
-- matchingIds() in components/search/listings.ts resolves the 'awd' slug
-- to its label ('All-wheel drive') via FEATURES before querying this table.
--
-- Idempotent: NOT EXISTS guard makes it safe to re-run.
-- VINs from Sudip's fleet sheet, Dec 16 2026.

insert into public.vehicle_features (vehicle_id, category, feature)
select v.id, 'Drivetrain', 'All-wheel drive'
from public.vehicles v
where v.vin in (
  '2HNYD2H36DH503612',
  'KM8K6CAB7NU913780',
  '5NMS2DA17PH006471',
  'KNDPMCACXH7121005',
  'JA4ARUAU3MU031321',
  '5TDBZRBHXNS251103',
  '7MUAAABG8RV114409',
  '2T3G1RFV7RC483547',
  '2T3G1RFV3SW514054',
  '5TDKSKFC1NS072233',
  '5J8YD4H95JL000952',
  'WBAVL1C52EVY13955',
  '1FMCU9G97EUB32467',
  '1FMCU9G64MUA38695',
  'WDCTG4GB7JJ508706',
  'JA4AZ3A39EZ014917'
)
and not exists (
  select 1 from public.vehicle_features f
  where f.vehicle_id = v.id and f.feature = 'All-wheel drive'
);
