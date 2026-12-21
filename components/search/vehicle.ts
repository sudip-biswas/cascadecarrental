import { bestDiscount, computePricing, countPeakDays, dayRates, lastMinuteBoostPct, DAYS_PER_MONTH, type DailyPrices } from "@/lib/pricing";
import { carPath } from "@/lib/site";
import { CLOSED_ACCOUNT_NAME, formatPrice, zonedInstant } from "@/lib/utils";
import { VEHICLE_PUBLIC, type PublicVehicle } from "@/lib/supabase/columns";
import type { VehicleImage } from "@/lib/supabase/types";
import { daysBetween, type DateKey } from "./dates";

/** A listed car as search and the home page load it. */
export type ListedVehicle = PublicVehicle & {
  vehicle_images: VehicleImage[];
  host: { full_name: string; top_host: boolean } | null;
  persona: { name: string } | null;
  vehicle_extras: { unlimited_miles: boolean; active: boolean }[];
  /** The host's own and dynamic day prices over the searched dates, when search has dates. */
  day_prices?: DailyPrices;
  /** What a day costs today, from withTodayPrices. */
  price_today_cents?: number;
};

/** Columns those pages select. */
export const LISTED_VEHICLE_SELECT = `${VEHICLE_PUBLIC}, delivery_enabled, trip_buffer_hours, weekend_min_two_days, three_day_discount_pct, two_week_discount_pct, three_week_discount_pct, last_minute_boost_pct, vehicle_images(*), vehicle_extras(unlimited_miles, active), host:profiles!host_id(full_name, top_host), persona:host_personas!persona_id(name)`;

export function coverImage(images: VehicleImage[] | null | undefined) {
  if (!images?.length) return null;
  return images.find((img) => img.is_cover) ?? [...images].sort((a, b) => a.position - b.position)[0];
}

export function firstName(fullName: string | null | undefined) {
  if (fullName === CLOSED_ACCOUNT_NAME) return fullName;
  return fullName?.trim().split(/\s+/)[0] || null;
}

/** Pay-now total for the dates, tax included: the number checkout starts on. */
export function tripTotalCents(vehicle: PublicVehicle & { day_prices?: DailyPrices }, from: DateKey, until: DateKey) {
  return tripPrice(vehicle, from, until).totalCents;
}

/**
 * The trip total, and what it would be without the car's trip-length discount
 * (null when none applies), so cards can strike through the higher price.
 */
export function tripPrice(vehicle: PublicVehicle & { day_prices?: DailyPrices }, from: DateKey, until: DateKey) {
  const days = daysBetween(from, until);
  const dayRatesCents = dayRates(vehicle.daily_rate_cents, from, days, vehicle.day_prices);
  const peakDays = countPeakDays(from, days, vehicle.day_prices);
  const input = {
    dailyRateCents: vehicle.daily_rate_cents,
    days,
    // Day prices + peak multipliers; always computed so card totals match checkout.
    dayRatesCents,
    rateType: "non_refundable" as const,
    boostPct: lastMinuteBoostPct(vehicle, zonedInstant(from)),
    peakDays,
  };
  const priced = computePricing({ ...input, discounts: vehicle });
  const full = priced.lengthDiscountCents > 0 ? computePricing({ ...input, discounts: {} }).totalCents : null;
  return {
    totalCents: priced.totalCents,
    beforeDiscountCents: full,
    discountLabel: priced.lengthDiscountLabel,
    discountPct: priced.lengthDiscountPct,
    /** The average a day over the dates, before discounts. */
    dailyCents: priced.dailyRateCents,
    days,
    peakDays,
  };
}

/**
 * About what a week costs without dates: today's price for seven days with the
 * car's 1-week discount, before tax. Null when the car has no weekly discount.
 */
export function weekPrice(vehicle: PublicVehicle & { price_today_cents?: number }) {
  const discount = bestDiscount(7, vehicle);
  if (!discount) return null;
  const week = (vehicle.price_today_cents ?? vehicle.daily_rate_cents) * 7;
  return { cents: week - Math.round((week * discount.pct) / 100), pct: discount.pct };
}

/**
 * About what a month costs without dates: today's price for 30 days with the
 * car's monthly discount, before tax. Null when the car has no monthly discount.
 */
export function monthPrice(vehicle: PublicVehicle & { price_today_cents?: number }) {
  const pct = vehicle.monthly_discount_pct ?? 0;
  if (!pct) return null;
  const month = (vehicle.price_today_cents ?? vehicle.daily_rate_cents) * DAYS_PER_MONTH;
  return { cents: month - Math.round((month * pct) / 100), pct };
}

/** What a card shows a day: the average over the dates, else today's dynamic price, never the bare daily rate. */
export function dayPriceCents(
  vehicle: PublicVehicle & { day_prices?: DailyPrices; price_today_cents?: number },
  dates?: { from: DateKey; until: DateKey } | null
) {
  return dates ? tripPrice(vehicle, dates.from, dates.until).dailyCents : (vehicle.price_today_cents ?? vehicle.daily_rate_cents);
}

/** A car's listing offers an unlimited miles add-on. */
export function offersUnlimitedMiles(vehicle: ListedVehicle) {
  return vehicle.vehicle_extras?.some((e) => e.unlimited_miles && e.active) ?? false;
}

export function carHref(
  vehicle: PublicVehicle,
  dates?: { from: DateKey; until: DateKey } | null,
  fromTime?: string,
  untilTime?: string,
) {
  if (!dates) return carPath(vehicle);
  const params = new URLSearchParams(dates);
  if (fromTime) params.set("fromTime", fromTime);
  if (untilTime) params.set("untilTime", untilTime);
  return `${carPath(vehicle)}?${params.toString()}`;
}

/** "$151": totals on cards are rounded to the dollar. Checkout shows the cents. */
export function roughPrice(cents: number) {
  return formatPrice(Math.round(cents / 100) * 100);
}

/** "0.6 mi" up close, "14 mi" further out. */
export function formatMiles(miles: number) {
  return `${miles < 10 ? miles.toFixed(1) : Math.round(miles)} mi`;
}
