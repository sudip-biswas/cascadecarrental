/** Listing limits shared by the wizard and POST /api/vehicles, so both reject the same things. */
export const LIMITS = {
  yearMax: new Date().getFullYear() + 1,
  mpgMin: 1,
  mpgMax: 150,
  seatsMin: 1,
  seatsMax: 15,
  plateMax: 10,
  rateMinCents: 1000,
  rateMaxCents: 100000,
  discountMaxPct: 50,
  milesMax: 2000,
  extraMileMaxCents: 500,
  minTripMax: 30,
  maxTripMax: 365,
  noticeMaxHours: 168,
  photosToList: 3,
  photosMax: 20,
  photoMaxBytes: 10 * 1024 * 1024,
} as const;

/** The longest trip a new car takes: three months, so monthly rentals fit. The column default matches. */
export const DEFAULT_MAX_TRIP_DAYS = 90;

/** Eligibility rules enforced on new listings only. Existing cars are grandfathered. */
export const ELIGIBILITY = {
  /** Oldest allowed model year — dynamically computed so it stays exactly 12 model years behind. */
  minModelYear: new Date().getFullYear() - 12,
  /** Odometer reading at the time of listing must be strictly below this. */
  maxMileage: 130_000,
  /** Fair market value must not exceed this. */
  maxValueUsd: 200_000,
} as const;

/** Vehicle categories that cannot be listed regardless of age, mileage, or title. */
export const EXCLUDED_TYPES =
  "Limousines, motorcycles, RVs, tow trucks, off-road-only vehicles, three-wheelers, and vehicles requiring a commercial license." as const;

export const TITLE_STATUSES = ["clean", "rebuilt", "salvage", "other"] as const;
export type TitleStatus = (typeof TITLE_STATUSES)[number];

export const TITLE_LABELS: Record<TitleStatus, string> = {
  clean: "Clean",
  rebuilt: "Rebuilt / Restored",
  salvage: "Salvage",
  other: "Other / Unknown",
};

export const VIN_PATTERN = /^[A-HJ-NPR-Z0-9]{17}$/;
