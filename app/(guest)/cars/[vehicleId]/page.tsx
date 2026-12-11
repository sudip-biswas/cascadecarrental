import type { Metadata } from "next";
import { addDays } from "@/components/host/days";
import { cache, Suspense } from "react";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import {
  Bike,
  Bluetooth,
  Camera,
  Cog,
  Compass,
  Eye,
  Flame,
  Fuel,
  Gauge,
  KeyRound,
  MapPin,
  Mountain,
  Navigation,
  PawPrint,
  Plug,
  Smartphone,
  Snowflake,
  Star,
  Sun,
  Ticket,
  Users,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { createClient, getUser } from "@/lib/supabase/server";
import { loadDailyPrices, unavailableRanges } from "@/lib/trips";
import { loadTripRules } from "@/lib/trip-rules";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadPickupSpots, publicOption } from "@/lib/locations";
import { rentalPageFor } from "@/lib/rentals";
import { NO_INDEX, OPEN_GRAPH, absoluteUrl, carIdFromSlug, carPath } from "@/lib/site";
import { VEHICLE_PUBLIC, type PublicVehicle } from "@/lib/supabase/columns";
import type { VehicleImage } from "@/lib/supabase/types";
import { HANDOVER_TIME, cn, formatDate, formatPrice, pluralize, toDateKey } from "@/lib/utils";
import { Tile, TileTitle, toneClass, type Tone } from "@/components/kit";
import { Button } from "@/components/ui/button";
import { JsonLd } from "@/components/seo/JsonLd";
import { PhotoGallery } from "@/components/vehicle/PhotoGallery";
import { CarBooking } from "@/components/vehicle/BookingSidebar";
import { FavoriteButton } from "@/components/vehicle/FavoriteButton";
import { FleetCard } from "@/components/vehicle/FleetCard";
import { IncludedWithTrip } from "@/components/vehicle/IncludedWithTrip";
import { RulesOfTheRoad } from "@/components/vehicle/RulesOfTheRoad";
import { ShareReport } from "@/components/vehicle/ShareReport";
import { SimilarCars } from "@/components/vehicle/SimilarCars";
import { CategoryBars } from "@/components/reviews/CategoryBars";
import { fuelLabel, typeLabel } from "@/components/search/categories";
import { daysBetween, readDates, type DateKey } from "@/components/search/dates";
import { coverImage, firstName } from "@/components/search/vehicle";
import type { RateType } from "@/lib/pricing";
import { guestHostName } from "@/lib/host";

export const instant = false;

type CarRow = PublicVehicle & {
  vehicle_images: VehicleImage[];
  vehicle_features: { category: string; feature: string }[];
  vehicle_extras: { name: string; active: boolean; position: number }[];
  host: { id: string; full_name: string; display_name: string | null; avatar_url: string | null; host_since: string | null; top_host: boolean } | null;
  persona: { id: string; name: string; avatar_url: string | null; host_since: string | null; bio: string | null; trip_count: number; rating: number | null; rating_count: number } | null;
};

type ReviewRow = {
  id: string;
  created_at: string;
  rating_overall: number;
  body: string | null;
  host_reply: string | null;
  reviewer: { full_name: string } | null;
};

const CAR_SELECT =
  `${VEHICLE_PUBLIC}, min_age, young_driver_fee_cents, delivery_enabled, airport_delivery_fee_cents, vehicle_images(*), vehicle_features(category, feature), vehicle_extras(name, active, position), host:profiles!host_id(id, full_name, display_name, avatar_url, host_since, top_host), persona:host_personas!persona_id(id, name, avatar_url, host_since, bio, trip_count, rating, rating_count)`;

/** Shared by the page and its metadata, so the car is read once per request. */
const getCar = cache(async (id: string) => {
  const supabase = await createClient();
  const { data } = await supabase.from("vehicles").select(CAR_SELECT).eq("id", id).neq("status", "suspended").maybeSingle();
  return data as unknown as CarRow | null;
});

/** "5 seats, gas, automatic, 200 mi a day included. $50 a day, instant book." */
function summary(car: CarRow, todayCents: number) {
  const specs = [
    `${car.seats} seats`,
    fuelLabel(car.fuel_type).toLowerCase(),
    car.transmission === "manual" ? "manual" : "automatic",
    `${car.distance_included_mi} mi a day included`,
  ].join(", ");
  const price = `${formatPrice(todayCents)} a day${car.instant_book ? ", instant book" : ""}`;
  return `${specs}. ${price}.`;
}

export async function generateMetadata({ params }: PageProps<"/cars/[vehicleId]">): Promise<Metadata> {
  const id = carIdFromSlug((await params).vehicleId);
  const car = id ? await getCar(id) : null;
  if (!car) return { title: "Car not found", ...NO_INDEX };

  const title = `${car.year} ${car.make} ${car.model} for rent in ${car.location_name}`;
  const host = car.host?.display_name ?? firstName(car.host?.full_name);
  const today = toDateKey(new Date());
  const todayCents = (await loadDailyPrices(car.id, today, addDays(today, 1)))[today] ?? car.daily_rate_cents;
  const description = `Rent this ${car.year} ${car.make} ${car.model}${host ? ` from ${host}` : ""} in ${car.location_name}. ${summary(car, todayCents)}`;
  const cover = coverImage(car.vehicle_images);
  return {
    title,
    description,
    alternates: { canonical: carPath(car) },
    openGraph: { ...OPEN_GRAPH, title, description, url: carPath(car), ...(cover && { images: [{ url: cover.url, alt: title }] }) },
    // Unlisted cars are only visible to their owner.
    ...(car.status === "listed" ? {} : NO_INDEX),
  };
}

const FEATURE_ICONS: Record<string, LucideIcon> = {
  "All-wheel drive": Compass,
  "Android Auto": Smartphone,
  "Apple CarPlay": Smartphone,
  "Backup camera": Camera,
  "Bike rack": Bike,
  "Blind spot warning": Eye,
  "Bluetooth": Bluetooth,
  "Child seat": Users,
  "GPS": Navigation,
  "Heated seats": Flame,
  "Keyless entry": KeyRound,
  "Pet friendly": PawPrint,
  "Ski rack": Mountain,
  "Snow tires": Snowflake,
  "Sunroof": Sun,
  "Toll pass": Ticket,
  "USB charger": Plug,
};

function VehicleFeatures({ features }: { features: { category: string; feature: string }[] }) {
  if (features.length === 0) return null;
  const groups = features.reduce<Record<string, string[]>>((acc, f) => {
    (acc[f.category] ??= []).push(f.feature);
    return acc;
  }, {});
  const groupEntries = Object.entries(groups).filter(([, list]) => list.length > 0);
  if (groupEntries.length === 0) return null;
  return (
    <Tile className="flex flex-col gap-4 rounded-[26px] sm:p-6">
      <TileTitle>Features</TileTitle>
      <div className="flex flex-col gap-4">
        {groupEntries.map(([category, list]) => (
          <div key={category} className="flex flex-col gap-2">
            <h3 className="text-[12px] font-extrabold tracking-widest text-slate uppercase">{category}</h3>
            <div className="flex flex-wrap gap-2">
              {list.map((feature) => {
                const Icon = FEATURE_ICONS[feature] ?? Cog;
                return (
                  <span key={feature} className="flex items-center gap-2 rounded-[12px] bg-board px-3 py-2">
                    <Icon className="size-[15px] shrink-0" strokeWidth={1.75} />
                    <span className="text-[13px] font-semibold">{feature}</span>
                  </span>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </Tile>
  );
}

function Spec({ icon: Icon, tone, title, body }: { icon: LucideIcon; tone: Tone; title: string; body: string }) {
  return (
    <div className="flex flex-col gap-4 rounded-[22px] bg-white p-[18px]">
      <span className={cn("flex size-11 items-center justify-center rounded-[13px]", toneClass[tone])}>
        <Icon className="size-[22px]" strokeWidth={1.75} />
      </span>
      <span>
        <span className="mb-1.5 block font-display text-[24px] leading-tight font-extrabold sm:text-[26px]">{title}</span>
        <span className="text-sm text-slate">{body}</span>
      </span>
    </div>
  );
}

function Stars({ value }: { value: number }) {
  return (
    <span className="flex items-center gap-0.5" aria-label={`${value} out of 5`}>
      {Array.from({ length: 5 }, (_, i) => (
        <Star key={i} className={cn("size-4", i < value ? "fill-ink" : "fill-line")} strokeWidth={0} />
      ))}
    </span>
  );
}

// ─── Streaming async components ───────────────────────────────────────────────

interface BookingSectionProps {
  car: CarRow;
  host: string;
  initialFrom: DateKey | undefined;
  initialUntil: DateKey | undefined;
  initialFromTime: string | undefined;
  initialUntilTime: string | undefined;
  initialRate: RateType;
  isLoggedIn: boolean;
  dates: { from: DateKey; until: DateKey } | null;
}

async function BookingSection({
  car,
  host,
  initialFrom,
  initialUntil,
  initialFromTime,
  initialUntilTime,
  initialRate,
  isLoggedIn,
  dates,
}: BookingSectionProps) {
  const supabase = await createClient();
  const [unavailable, dailyPrices, tripRules, spots] = await Promise.all([
    unavailableRanges(car.id),
    loadDailyPrices(car.id, toDateKey(new Date())),
    loadTripRules(supabase, car.id),
    loadPickupSpots(createAdminClient(), car),
  ]);
  const pickup = spots.map(publicOption);
  const todayCents = dailyPrices[toDateKey(new Date())] ?? car.daily_rate_cents;
  const contactHref = `/contact?car=${encodeURIComponent(`${car.year} ${car.make} ${car.model}`)}${dates?.from ? `&from=${dates.from}` : ""}${dates?.until ? `&until=${dates.until}` : ""}`;

  return (
    <CarBooking
      layout={false}
      vehicle={{
        id: car.id,
        daily_rate_cents: car.daily_rate_cents,
        weekly_discount_pct: car.weekly_discount_pct,
        monthly_discount_pct: car.monthly_discount_pct,
        three_day_discount_pct: car.three_day_discount_pct,
        two_week_discount_pct: car.two_week_discount_pct,
        three_week_discount_pct: car.three_week_discount_pct,
        last_minute_boost_pct: car.last_minute_boost_pct,
        min_trip_days: car.min_trip_days,
        max_trip_days: car.max_trip_days,
        advance_notice_hours: car.advance_notice_hours,
        instant_book: car.instant_book,
      }}
      hostName={host}
      unavailable={unavailable}
      dailyPrices={dailyPrices}
      todayCents={todayCents}
      initialFrom={initialFrom}
      initialUntil={initialUntil}
      initialFromTime={initialFromTime}
      initialUntilTime={initialUntilTime}
      initialRate={initialRate}
      isLoggedIn={isLoggedIn}
      tripRules={tripRules ?? undefined}
      pickup={pickup}
      contactHref={contactHref}
      perks={{
        minAge: car.min_age,
        youngDriverFeeCents: car.young_driver_fee_cents,
        delivery: pickup.length > 1,
        extras: car.vehicle_extras.filter((e) => e.active).sort((a, b) => a.position - b.position).map((e) => e.name),
        depositCents: car.deposit_cents || undefined,
      }}
    />
  );
}

interface CarReviewsProps {
  vehicleId: string;
  host: string;
  ratingAvg: number | null;
}

async function CarReviews({ vehicleId, host, ratingAvg }: CarReviewsProps) {
  const supabase = await createClient();
  const [{ data: reviewData }, { data: categoryRatings }] = await Promise.all([
    supabase
      .from("reviews")
      .select("id, created_at, rating_overall, body, host_reply, reviewer:profiles!reviewer_id(full_name)")
      .eq("vehicle_id", vehicleId)
      .eq("kind", "guest_to_host")
      .order("created_at", { ascending: false })
      .limit(10),
    supabase
      .from("reviews")
      .select("rating_cleanliness, rating_maintenance, rating_communication, rating_convenience, rating_accuracy")
      .eq("vehicle_id", vehicleId)
      .eq("kind", "guest_to_host"),
  ]);
  const reviews = (reviewData ?? []) as unknown as ReviewRow[];

  return reviews.length ? (
    <Tile className="flex flex-col gap-4 rounded-[24px]">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <TileTitle>Reviews</TileTitle>
        {ratingAvg && (
          <span className="flex items-center gap-1.5 text-base font-bold">
            <Star className="size-4 fill-ink" strokeWidth={0} />
            {ratingAvg.toFixed(2)}
            <span className="font-medium text-slate">· {pluralize(reviews.length, "review")}</span>
          </span>
        )}
      </div>
      <CategoryBars reviews={categoryRatings ?? []} />
      <ul className="flex flex-col gap-2">
        {reviews.map((review) => (
          <li key={review.id} className="flex flex-col gap-2 rounded-[18px] bg-board p-4">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[15px] font-bold">
                {firstName(review.reviewer?.full_name) ?? "A guest"}
                <span className="font-medium text-slate"> · {formatDate(review.created_at, { day: undefined, month: "long" })}</span>
              </span>
              <Stars value={review.rating_overall} />
            </div>
            {review.body && <p className="text-[15px] leading-[1.5]">{review.body}</p>}
            {review.host_reply && (
              <p className="rounded-[14px] bg-white px-3.5 py-2.5 text-sm text-slate">
                <span className="font-bold text-ink">{host}: </span>
                {review.host_reply}
              </p>
            )}
          </li>
        ))}
      </ul>
    </Tile>
  ) : (
    <div className="flex flex-wrap items-center gap-4 rounded-[24px] bg-white p-5 sm:p-[22px]">
      <span className="flex size-[52px] items-center justify-center rounded-[15px] bg-butter">
        <Star className="size-6" strokeWidth={1.75} />
      </span>
      <span className="flex-[1_1_240px]">
        <span className="mb-1.5 block font-display text-[24px] font-extrabold">Be the first to review</span>
        <span className="text-[15px] text-slate">Reviews appear here after each completed trip.</span>
      </span>
    </div>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default async function CarPage({ params, searchParams }: PageProps<"/cars/[vehicleId]">) {
  const slug = (await params).vehicleId;
  const vehicleId = carIdFromSlug(slug);
  if (!vehicleId) notFound();
  const query = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const dates = readDates(one(query.from), one(query.until));
  const rate = one(query.rate) === "refundable" ? "refundable" : "non_refundable";
  const fromTime = one(query.fromTime);
  const untilTime = one(query.untilTime);

  const supabase = await createClient();
  const [car, user] = await Promise.all([getCar(vehicleId), getUser()]);
  if (!car) notFound();

  // Old links used the bare id, and a car's name or place can change.
  const path = carPath(car);
  if (`/cars/${slug}` !== path) {
    const qs = new URLSearchParams(Object.entries(query).flatMap(([k, v]) => (typeof v === "string" ? [[k, v]] : []))).toString();
    permanentRedirect(qs ? `${path}?${qs}` : path);
  }
  const isOwner = user?.id === car.host_id;

  // Fast single-row indexed lookup; start immediately after Wave 1.
  const favoriteQ = user
    ? supabase.from("favorites").select("vehicle_id").eq("user_id", user.id).eq("vehicle_id", vehicleId).maybeSingle()
    : Promise.resolve({ data: null });
  const { data: favorite } = await favoriteQ;

  const name = `${car.make} ${car.model}`;
  const host = car.persona?.name ?? guestHostName(car.host, "the host");
  const hostSince = car.persona?.host_since ?? car.host?.host_since;
  const hostAvatar = car.persona?.avatar_url ?? car.host?.avatar_url ?? null;
  const hostBio = car.persona?.bio ?? null;
  const hostProfileHref = car.persona?.id ? `/hosts/${car.persona.id}` : null;
  const days = dates ? daysBetween(dates.from, dates.until) : null;
  const backParams = new URLSearchParams(dates ?? {}).toString();
  const backHref = backParams ? `/search?${backParams}` : "/search";

  const isElectric = car.fuel_type === "electric";
  const fuelNote = isElectric ? "Return it as charged as you got it" : "Return it as full as you got it";

  const rentalPage = rentalPageFor(car);
  const structured = [
    {
      "@context": "https://schema.org",
      "@type": ["Product", "Car"],
      name: `${car.year} ${name}${car.trim ? ` ${car.trim}` : ""}`,
      description: car.description || summary(car, car.daily_rate_cents),
      url: absoluteUrl(path),
      image: [...car.vehicle_images].sort((a, b) => a.position - b.position).map((img) => img.url),
      brand: { "@type": "Brand", name: car.make },
      model: car.model,
      vehicleModelDate: String(car.year),
      color: car.color || undefined,
      bodyType: typeLabel(car.vehicle_type),
      fuelType: fuelLabel(car.fuel_type),
      vehicleTransmission: car.transmission === "manual" ? "Manual" : "Automatic",
      seatingCapacity: car.seats,
      numberOfDoors: car.doors || undefined,
      offers: {
        "@type": "Offer",
        url: absoluteUrl(path),
        price: (car.daily_rate_cents / 100).toFixed(2),
        priceCurrency: "USD",
        priceSpecification: {
          "@type": "UnitPriceSpecification",
          price: (car.daily_rate_cents / 100).toFixed(2),
          priceCurrency: "USD",
          unitCode: "DAY",
          referenceQuantity: { "@type": "QuantitativeValue", value: 1, unitCode: "DAY" },
        },
        businessFunction: "http://purl.org/goodrelations/v1#LeaseOut",
        availability: car.status === "listed" ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
        areaServed: { "@type": "City", name: "Seattle" },
        availableAtOrFrom: { "@type": "Place", name: car.location_name },
      },
      ...(car.trip_count > 0 && car.rating_avg
        ? {
            aggregateRating: {
              "@type": "AggregateRating",
              ratingValue: car.rating_avg.toFixed(2),
              reviewCount: car.trip_count,
              bestRating: 5,
              worstRating: 1,
            },
          }
        : {}),
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { name: "Cascade", path: "/" },
        { name: "Car rental in Seattle", path: "/seattle" },
        ...(rentalPage ? [{ name: rentalPage.h1, path: `/seattle/${rentalPage.slug}` }] : []),
        { name: `${car.year} ${name}`, path },
      ].map((crumb, i) => ({ "@type": "ListItem", position: i + 1, name: crumb.name, item: absoluteUrl(crumb.path) })),
    },
  ];

  // First-paint details: title, specs, features, location, description.
  // Reviews stream in separately via CarReviews below.
  const details = (
    <>
      <div className="flex flex-col gap-2.5 py-1.5">
        <div className="flex items-start justify-between gap-3">
          <h1 className="headline text-[clamp(40px,6vw,88px)] leading-none">{name}</h1>
          {!isOwner && <FavoriteButton vehicleId={car.id} userId={user?.id ?? null} saved={!!favorite} size="lg" />}
        </div>
        <div className="flex flex-wrap items-center gap-2.5 text-[15px] text-slate sm:text-lg">
          {car.year}
          {car.trim ? ` ${car.trim}` : ""} · {car.location_name}
          {car.trip_count > 0 && car.rating_avg ? (
            <span className="flex items-center gap-1 font-bold text-ink">
              <Star className="size-4 fill-ink" strokeWidth={0} />
              {car.rating_avg.toFixed(2)}
              <span className="font-medium text-slate">· {pluralize(car.trip_count, "trip")}</span>
            </span>
          ) : car.trip_count > 0 ? (
            <span>{pluralize(car.trip_count, "trip")}</span>
          ) : null}
        </div>
      </div>

      {car.status !== "listed" && (
        <Tile tone="butter" className="rounded-[22px] py-4 text-[15px]">
          This car is unlisted, so guests can&apos;t find or book it. Only you can see this page.
        </Tile>
      )}

      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
        <Spec
          icon={Users}
          tone="sky"
          title={`${car.seats} seats`}
          body={[typeLabel(car.vehicle_type), car.doors ? `${car.doors} doors` : null].filter(Boolean).join(", ")}
        />
        <Spec
          icon={isElectric ? Zap : Fuel}
          tone="butter"
          title={fuelLabel(car.fuel_type)}
          body={
            car.range_miles
              ? `${car.range_miles} mi range`
              : car.mpg
                ? `${car.mpg} MPG. ${fuelNote}.`
                : fuelNote
          }
        />
        <Spec icon={Cog} tone="lilac" title={car.transmission === "manual" ? "Manual" : "Automatic"} body="Gearbox" />
        <Spec
          icon={Gauge}
          tone="mint"
          title={`${car.distance_included_mi} mi/day`}
          body={`Then ${car.extra_mile_fee_cents}¢ a mile`}
        />
      </div>

      <div className="grid gap-2.5">
        <IncludedWithTrip
          days={days}
          distanceIncludedMi={car.distance_included_mi}
          extraMileFeeCents={car.extra_mile_fee_cents}
          delivery={car.delivery_enabled}
        />
        <VehicleFeatures features={car.vehicle_features} />
        <Tile tone="sky" className="flex flex-col gap-3.5 rounded-[26px] sm:p-6">
          <TileTitle className="tracking-[-0.02em] text-ink">Where it is</TileTitle>
          <span className="flex items-center gap-3 rounded-[18px] bg-white px-4 py-3.5 text-ink">
            <MapPin className="size-5 shrink-0" strokeWidth={1.75} />
            <span className="text-base font-bold">{car.location_name}</span>
          </span>
          <p className="text-[15px]">
            We meet you at the{" "}
            <a
              href="https://maps.google.com/?q=18740+International+Blvd+SeaTac+WA"
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold underline"
            >
              DoubleTree by Hilton Seattle Airport
            </a>
            , 18740 International Blvd, SeaTac WA 98188.{" "}
            Text us when you land — we&apos;ll have your car waiting. Return to the same spot.
          </p>
        </Tile>
      </div>

      {car.description && (
        <Tile className="flex flex-col gap-2 rounded-[24px]">
          <TileTitle>About this car</TileTitle>
          <p className="text-base leading-[1.5] whitespace-pre-line text-slate">{car.description}</p>
        </Tile>
      )}
    </>
  );

  const leftColumn = (
    <div className="flex min-w-0 flex-[999_1_600px] flex-col gap-3.5">
      {details}
      <Suspense fallback={<div className="h-48 animate-pulse rounded-[24px] bg-white" />}>
        <CarReviews vehicleId={vehicleId} host={host} ratingAvg={car.rating_avg} />
      </Suspense>
      <FleetCard messageHref={!isOwner && car.host ? `/messages/new?host=${car.host.id}` : null} />
      <RulesOfTheRoad
        host={host}
        electric={isElectric}
        distanceIncludedMi={car.distance_included_mi}
        extraMileFeeCents={car.extra_mile_fee_cents}
      />
      <ShareReport vehicleId={car.id} title={`${car.year} ${name}`} path={path} userId={user?.id ?? null} isOwner={isOwner} />
    </div>
  );

  return (
    <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-5 px-4 pt-0 sm:px-6 sm:pt-5 lg:pb-16">
      <JsonLd data={structured} />
      <PhotoGallery images={car.vehicle_images} vehicleName={`${car.year} ${name}`} backHref={backHref} />

      {isOwner ? (
        <div className="flex flex-wrap items-start gap-5 pb-16">
          {leftColumn}
          <aside className="flex min-w-0 flex-[1_1_360px] flex-col gap-3 rounded-[30px] bg-white p-[22px] lg:sticky lg:top-4">
            <span className="font-display text-[28px] font-extrabold">This is your car</span>
            <p className="text-[15px] text-slate">This is how guests see it. You can&apos;t book your own car.</p>
            <Button asChild size="lg">
              <Link href={`/host/vehicles/${car.id}`}>Manage this car</Link>
            </Button>
          </aside>
        </div>
      ) : (
        <div className="flex flex-wrap items-start gap-5 pb-16">
          {leftColumn}
          <Suspense
            fallback={
              <div className="h-[480px] min-w-0 flex-[1_1_360px] animate-pulse rounded-[30px] bg-white" />
            }
          >
            <BookingSection
              car={car}
              host={host}
              initialFrom={dates?.from}
              initialUntil={dates?.until}
              initialFromTime={fromTime}
              initialUntilTime={untilTime}
              initialRate={rate as RateType}
              isLoggedIn={!!user}
              dates={dates}
            />
          </Suspense>
        </div>
      )}

      <Suspense fallback={<div className="h-[220px] animate-pulse rounded-[28px] bg-white/50" />}>
        <SimilarCars vehicleId={car.id} vehicleType={car.vehicle_type} dailyRateCents={car.daily_rate_cents} dates={dates} />
      </Suspense>
    </div>
  );
}
