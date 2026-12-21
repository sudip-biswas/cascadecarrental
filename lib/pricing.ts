import { seattleParts } from "@/lib/utils";

const TAX_RATE = 0.109; // ~10.9% blended tax rate

/** Multiplier applied to days inside a peak holiday window. */
export const HOLIDAY_MULTIPLIER = 1.3;
/** Multiplier applied to Fridays and Saturdays outside a peak window. */
export const WEEKEND_MULTIPLIER = 1.15;

/** Day-of-month for the nth occurrence of weekday (0=Sun..6=Sat) in a month. */
function nthWeekday(year: number, month: number, weekday: number, n: number): number {
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  return 1 + ((weekday - firstDow + 7) % 7) + (n - 1) * 7;
}

/** Day-of-month for the last occurrence of weekday (0=Sun..6=Sat) in a month. */
function lastWeekday(year: number, month: number, weekday: number): number {
  const dim = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const lastDow = new Date(Date.UTC(year, month - 1, dim)).getUTCDay();
  return dim - ((lastDow - weekday + 7) % 7);
}

/** True when the Pacific calendar date falls inside an annual peak holiday window. */
function isInPeakWindow(year: number, month: number, day: number): boolean {
  const d = Date.UTC(year, month - 1, day);

  // Christmas / New Year: Dec 20 – Jan 2
  if (month === 12 && day >= 20) return true;
  if (month === 1 && day <= 2) return true;

  // Independence Day: Jul 3–5
  if (month === 7 && day >= 3 && day <= 5) return true;

  // Thanksgiving: Wed before 4th Thu of November → following Sunday
  const turkey = nthWeekday(year, 11, 4, 4); // 4 = Thursday
  if (d >= Date.UTC(year, 10, turkey - 1) && d <= Date.UTC(year, 10, turkey + 3)) return true;

  // Memorial Day: Fri before last Mon of May → that Monday
  const memDay = lastWeekday(year, 5, 1); // 1 = Monday
  if (d >= Date.UTC(year, 4, memDay - 3) && d <= Date.UTC(year, 4, memDay)) return true;

  // Labor Day: Fri before first Mon of September → that Monday
  const laborDay = nthWeekday(year, 9, 1, 1); // 1 = Monday
  if (d >= Date.UTC(year, 8, laborDay - 3) && d <= Date.UTC(year, 8, laborDay)) return true;

  return false;
}

/**
 * Per-day multiplier for a Pacific calendar date key ("YYYY-MM-DD").
 * Peak holiday windows → 1.3; Friday or Saturday → 1.15; otherwise 1.0.
 * Max wins: a peak-window Fri/Sat is 1.3×, never stacked.
 */
export function peakMultiplierFor(key: string): number {
  const [y, m, d] = key.split("-").map(Number);
  if (isInPeakWindow(y, m, d)) return HOLIDAY_MULTIPLIER;
  const dow = new Date(`${key}T12:00:00Z`).getUTCDay(); // 5 = Fri, 6 = Sat
  if (dow === 5 || dow === 6) return WEEKEND_MULTIPLIER;
  return 1.0;
}

/**
 * How many days in a date range will carry a peak multiplier (host-overridden days excluded).
 * Used to decide whether to show a "peak/holiday pricing" notice.
 */
export function countPeakDays(fromKey: string, days: number, prices: DailyPrices = {}): number {
  const start = Date.parse(`${fromKey}T12:00:00Z`);
  let count = 0;
  for (let i = 0; i < days; i++) {
    const key = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
    if (!(key in prices) && peakMultiplierFor(key) > 1) count++;
  }
  return count;
}

export type ProtectionPlan = "basic" | "standard" | "premium";
export type RateType = "refundable" | "non_refundable";

export const PROTECTION_DAILY_CENTS: Record<ProtectionPlan, number> = {
  basic: 999,
  standard: 1699,
  premium: 2499,
};

/** Roadside assistance add-on, sold separately from the protection plan. */
export const ROADSIDE_DAILY_CENTS = 299;

/** Display names for protection plans. "premium" is marketed as "Complete". */
export const PROTECTION_PLAN_NAMES: Record<ProtectionPlan, string> = {
  basic: "Basic",
  standard: "Standard",
  premium: "Complete",
};

/** Max guest out-of-pocket for each plan, in dollars. null means $0. */
export const PROTECTION_OUT_OF_POCKET: Record<ProtectionPlan, number | null> = {
  basic: 3000,
  standard: 500,
  premium: null,
};

/** Discount for paying up front with no refund after 24 hours. */
export const NON_REFUNDABLE_DISCOUNT = 0.09;

/** Share of the rental subtotal paid out to the host. Tax and protection stay with Cascade. */
export const HOST_SHARE = 0.8;

/** Trip-length discounts, shortest first. A trip gets the best one it qualifies for, never a stack. */
export const DISCOUNT_TIERS = [
  { column: "three_day_discount_pct", days: 3, name: "3-day", label: "3+ day discount" },
  { column: "weekly_discount_pct", days: 7, name: "1-week", label: "1+ week discount" },
  { column: "two_week_discount_pct", days: 14, name: "2-week", label: "2+ week discount" },
  { column: "three_week_discount_pct", days: 21, name: "3-week", label: "3+ week discount" },
  { column: "monthly_discount_pct", days: 30, name: "1-month", label: "1+ month discount" },
] as const;

export type DiscountColumn = (typeof DISCOUNT_TIERS)[number]["column"];

/** What a new car starts with, like Turo's suggested discounts. The column defaults match. */
export const DEFAULT_DISCOUNTS: Record<DiscountColumn, number> = {
  three_day_discount_pct: 5,
  weekly_discount_pct: 15,
  two_week_discount_pct: 20,
  three_week_discount_pct: 25,
  monthly_discount_pct: 30,
};

/** A month of renting is 30 days, the length the monthly discount starts at. */
export const DAYS_PER_MONTH = 30;

/** A car's discount for each trip length, in percent. A vehicle row fits as is. */
export type DiscountTiers = Partial<Record<DiscountColumn, number>>;

/** The tier a trip of this many days gets, or null when none applies. */
export function bestDiscount(days: number, tiers: DiscountTiers): { pct: number; label: string } | null {
  let best: { pct: number; label: string } | null = null;
  for (const tier of DISCOUNT_TIERS) {
    const pct = tiers[tier.column] ?? 0;
    if (days >= tier.days && pct > 0 && pct >= (best?.pct ?? 0)) best = { pct, label: tier.label };
  }
  return best;
}

/** Pick-up this close to booking counts as last minute, so the car's boost applies. */
export const LAST_MINUTE_HOURS = 24;

/** True when pick-up is within 24 hours of booking: a same-day or next-morning trip. */
export function isLastMinute(startsAt: string | Date, bookedAt: string | Date = new Date()): boolean {
  return new Date(startsAt).getTime() - new Date(bookedAt).getTime() < LAST_MINUTE_HOURS * 3_600_000;
}

/** The car's boost if this trip is last minute, else 0. */
export function lastMinuteBoostPct(
  car: { last_minute_boost_pct?: number | null },
  startsAt: string | Date,
  bookedAt: string | Date = new Date()
): number {
  return car.last_minute_boost_pct && isLastMinute(startsAt, bookedAt) ? car.last_minute_boost_pct : 0;
}

/** A host's own prices for single days, in cents, keyed by Pacific date ("2026-10-18"). */
export type DailyPrices = Record<string, number>;

/** What a calendar price change did: each car's new day prices, null where it went back to the daily rate. */
export type PriceChanges = Record<string, Record<string, number | null>>;

/**
 * What each day of a trip costs: the host's price for that day if they set one (no multiplier
 * on top), otherwise the car's flat rate × the peak multiplier for that calendar date.
 */
export function dayRates(
  dailyRateCents: number,
  fromKey: string,
  days: number,
  prices: DailyPrices = {}
): number[] {
  const start = Date.parse(`${fromKey}T12:00:00Z`);
  return Array.from({ length: days }, (_, i) => {
    const key = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
    if (key in prices) return prices[key];
    return Math.round(dailyRateCents * peakMultiplierFor(key));
  });
}

/**
 * The rental for a stretch of days from a date, after its trip-length discount
 * and before tax: "$412/week, save 15%". Day prices make it match checkout.
 */
export function stretchPrice(
  dailyRateCents: number,
  fromKey: string,
  days: number,
  prices: DailyPrices,
  discounts: DiscountTiers
): { cents: number; pct: number } {
  const priced = computePricing({
    dailyRateCents,
    days,
    dayRatesCents: dayRates(dailyRateCents, fromKey, days, prices),
    rateType: "refundable",
    discounts,
  });
  return { cents: priced.rentalCents, pct: priced.lengthDiscountPct };
}

/** An extra on the bill, priced per day or once per trip. */
export interface ExtraLine {
  id: string;
  name: string;
  per: "day" | "trip";
  price_cents: number;
  quantity: number;
  unlimited_miles?: boolean;
}

export interface PricingInput {
  dailyRateCents: number;
  days: number;
  /** Each day's rate, from dayRates. Replaces dailyRateCents × days when given. */
  dayRatesCents?: number[];
  protectionPlan?: ProtectionPlan | null;
  rateType?: RateType;
  weeklyDiscountPct?: number;
  monthlyDiscountPct?: number;
  /** Every tier, e.g. the vehicle row. Wins over weeklyDiscountPct and monthlyDiscountPct. */
  discounts?: DiscountTiers;
  /** Last-minute boost in percent, from lastMinuteBoostPct. Zero when the trip isn't last minute. */
  boostPct?: number;
  extras?: ExtraLine[];
  deliveryCents?: number;
  /** Per day, for drivers under 25. Zero when it doesn't apply. */
  youngDriverDailyCents?: number;
  promo?: PromoTerms | null;
  /** Days priced at a peak multiplier (not host-overridden). Set by callers via countPeakDays. */
  peakDays?: number;
}

/** What a promo code takes off. Cascade pays for it, so it never lowers the host's share. */
export interface PromoTerms {
  code: string;
  percentOff: number | null;
  amountOffCents: number | null;
}

export interface PricingResult {
  /** The car's rate, or the average when days are priced differently. */
  dailyRateCents: number;
  /** True when the days don't all cost the same, so dailyRateCents is an average. */
  ratesVary: boolean;
  days: number;
  /** Rental before any boost or discount. */
  baseCents: number;
  /** Added for a last-minute trip. Discounts apply after it. */
  boostCents: number;
  boostPct: number;
  /** The best trip-length tier, e.g. 3+ days or 1+ week. */
  lengthDiscountCents: number;
  lengthDiscountPct: number;
  /** "3+ day discount", or null when no tier applies. */
  lengthDiscountLabel: string | null;
  /** Pay-now discount. */
  savingsCents: number;
  /** Rental after discounts. */
  rentalCents: number;
  extras: (ExtraLine & { total_cents: number })[];
  extrasCents: number;
  deliveryCents: number;
  /** Rental, extras and delivery. This is what the host is paid from. */
  subtotalCents: number;
  youngDriverCents: number;
  promoCode: string | null;
  promoCents: number;
  protectionCostCents: number;
  taxCents: number;
  totalCents: number;
  /** Days in this quote that carry a peak multiplier. 0 means no peak pricing. */
  peakDays: number;
}

/** Weekly (7+ days) or monthly (30+ days) discount on its own. */
export function lengthDiscountPct(days: number, weeklyPct = 0, monthlyPct = 0): number {
  return bestDiscount(days, { weekly_discount_pct: weeklyPct, monthly_discount_pct: monthlyPct })?.pct ?? 0;
}

export function computePricing(input: PricingInput): PricingResult {
  const {
    days,
    dayRatesCents,
    protectionPlan,
    rateType = "non_refundable",
    weeklyDiscountPct = 0,
    monthlyDiscountPct = 0,
    discounts,
    boostPct = 0,
    extras = [],
    deliveryCents = 0,
    youngDriverDailyCents = 0,
    promo = null,
    peakDays = 0,
  } = input;

  const baseCents = dayRatesCents
    ? dayRatesCents.reduce((sum, cents) => sum + cents, 0)
    : input.dailyRateCents * days;
  const ratesVary = !!dayRatesCents && dayRatesCents.some((cents) => cents !== dayRatesCents[0]);
  const dailyRateCents = dayRatesCents
    ? ratesVary
      ? Math.round(baseCents / days)
      : dayRatesCents[0]
    : input.dailyRateCents;
  const boostCents = Math.round((baseCents * boostPct) / 100);
  const boostedCents = baseCents + boostCents;
  const tier = bestDiscount(
    days,
    discounts ?? { weekly_discount_pct: weeklyDiscountPct, monthly_discount_pct: monthlyDiscountPct }
  );
  const pct = tier?.pct ?? 0;
  const lengthDiscountCents = Math.round((boostedCents * pct) / 100);
  const afterLength = boostedCents - lengthDiscountCents;

  const savingsCents =
    rateType === "non_refundable" ? Math.round(afterLength * NON_REFUNDABLE_DISCOUNT) : 0;
  const rentalCents = afterLength - savingsCents;

  const pricedExtras = extras
    .filter((e) => e.quantity > 0)
    .map((e) => ({ ...e, total_cents: e.price_cents * e.quantity * (e.per === "day" ? days : 1) }));
  const extrasCents = pricedExtras.reduce((sum, e) => sum + e.total_cents, 0);
  const subtotalCents = rentalCents + extrasCents + deliveryCents;

  const protectionCostCents = protectionPlan
    ? PROTECTION_DAILY_CENTS[protectionPlan] * days
    : 0;
  const youngDriverCents = youngDriverDailyCents * days;

  const beforePromo = subtotalCents + protectionCostCents + youngDriverCents;
  const promoCents = promo
    ? Math.min(
        beforePromo,
        promo.percentOff ? Math.round((rentalCents * promo.percentOff) / 100) : (promo.amountOffCents ?? 0)
      )
    : 0;

  const taxCents = Math.round((beforePromo - promoCents) * TAX_RATE);
  const totalCents = beforePromo - promoCents + taxCents;

  return {
    dailyRateCents,
    ratesVary,
    days,
    baseCents,
    boostCents,
    boostPct: boostCents > 0 ? boostPct : 0,
    lengthDiscountCents,
    lengthDiscountPct: pct,
    lengthDiscountLabel: tier?.label ?? null,
    savingsCents,
    rentalCents,
    extras: pricedExtras,
    extrasCents,
    deliveryCents,
    subtotalCents,
    youngDriverCents,
    promoCode: promoCents > 0 && promo ? promo.code : null,
    promoCents,
    protectionCostCents,
    taxCents,
    totalCents,
    peakDays,
  };
}

/**
 * Days billed for a trip, counted in Seattle wall-clock days.
 * Any partial day (return time later than pickup time on the last calendar day)
 * bills in full. A same-time round-trip across a DST clock change stays 1 day
 * regardless of the real-hour difference (23h spring / 25h fall).
 * Minimum 1 day.
 */
export function tripDays(startsAt: string | Date, endsAt: string | Date): number {
  const start = seattleParts(new Date(startsAt));
  const end = seattleParts(new Date(endsAt));
  const dateDiff = Math.round(
    (Date.parse(`${end.key}T00:00:00Z`) - Date.parse(`${start.key}T00:00:00Z`)) / 86_400_000
  );
  return Math.max(1, dateDiff + (end.time > start.time ? 1 : 0));
}

export function hostEarningsCents(subtotalCents: number): number {
  return Math.round(subtotalCents * HOST_SHARE);
}

/** What the host takes home from a flexible trip at the car's rate, after a discount and Cascade's fee. */
export function takeHomeCents(dailyRateCents: number, days: number, discountPct = 0): number {
  const base = dailyRateCents * days;
  return hostEarningsCents(base - Math.round((base * discountPct) / 100));
}

/** Under this age a driver pays the car's young driver fee. */
export const YOUNG_DRIVER_AGE = 25;

/** Whole years old on a given day. */
export function ageOn(dateOfBirth: string, on: Date): number {
  const [y, m, d] = dateOfBirth.split("-").map(Number);
  const onY = on.getUTCFullYear();
  const onM = on.getUTCMonth() + 1;
  const onD = on.getUTCDate();
  return onY - y - (onM < m || (onM === m && onD < d) ? 1 : 0);
}

/** Miles between two points, as the crow flies. */
export function milesBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(h));
}

export interface DeliverySettings {
  delivery_enabled: boolean;
  delivery_radius_mi: number;
  delivery_fee_cents: number;
  delivery_fee_per_mi_cents: number;
  airport_delivery_fee_cents: number | null;
  location_lat: number;
  location_lng: number;
}

/** Sea-Tac's arrivals curb. Airport delivery goes here at the host's airport price. */
export const AIRPORT = { name: "Seattle-Tacoma International Airport", lat: 47.4436, lng: -122.3016 };

export type DeliveryQuote =
  | { ok: true; cents: number; miles: number }
  | { ok: false; reason: string };

/** What delivering the car to a spot costs, or why it can't go there. */
export function deliveryQuote(
  car: DeliverySettings,
  to: { lat: number; lng: number; airport?: boolean }
): DeliveryQuote {
  if (to.airport) {
    if (car.airport_delivery_fee_cents == null) return { ok: false, reason: "This host doesn't deliver to the airport." };
    return { ok: true, cents: car.airport_delivery_fee_cents, miles: milesBetween({ lat: car.location_lat, lng: car.location_lng }, AIRPORT) };
  }
  if (!car.delivery_enabled) return { ok: false, reason: "This host doesn't deliver." };
  const miles = milesBetween({ lat: car.location_lat, lng: car.location_lng }, to);
  if (miles > car.delivery_radius_mi) {
    return { ok: false, reason: `That's ${Math.round(miles)} mi away. This host delivers up to ${car.delivery_radius_mi} mi.` };
  }
  return { ok: true, cents: car.delivery_fee_cents + Math.round(miles * car.delivery_fee_per_mi_cents), miles };
}
