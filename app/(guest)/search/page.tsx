import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { CalendarSearch, Hourglass, List, Map as MapIcon, PlaneLanding, SearchX } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { Container, EmptyState, Tile } from "@/components/kit";
import { Button } from "@/components/ui/button";
import { FilterBar, SortMenu } from "@/components/search/FilterBar";
import { SearchForm } from "@/components/search/SearchForm";
import { VehicleCard } from "@/components/search/VehicleCard";
import { VehicleGridSkeleton } from "@/components/search/VehicleCardSkeleton";
import { SearchMap } from "@/components/search/SearchMap";
import { loadFavorites } from "@/components/search/favorites";
import { mapPins } from "@/components/search/map";
import { FILTER_KEYS, hasFilters, parseSearchParams, type SearchFilters } from "@/components/search/params";
import { filterOptions } from "@/components/search/listings";
import { distanceFrom, searchCars } from "@/components/search/search";
import type { ListedVehicle } from "@/components/search/vehicle";
import { AIRPORT, isLastMinute } from "@/lib/pricing";
import { cn, formatRange, pluralize, zonedInstant } from "@/lib/utils";

export const instant = false;

// Filtered and dated views are endless, so search stays out of the index and
// the Seattle pages are the ones that rank. Crawlers still follow its links.
export const metadata: Metadata = {
  title: "Find a car",
  robots: { index: false, follow: true },
};

type View = "list" | "map";

async function loadCars(filters: SearchFilters) {
  return searchCars(await createClient(), filters);
}

/** The filter pills, with the makes and years that are actually listed. */
async function Filters() {
  return <FilterBar options={await filterOptions(await createClient())} />;
}

function placeName(filters: SearchFilters) {
  return filters.where ?? (filters.nearSea ? "SEA" : "Seattle");
}

function heading(count: number, filters: SearchFilters) {
  const place = filters.where ? ` near ${filters.where}` : filters.nearSea ? " near SEA" : " in Seattle";
  const when = filters.dates
    ? `, ${formatRange(zonedInstant(filters.dates.from), zonedInstant(filters.dates.until))}`
    : "";
  if (filters.months) return `${pluralize(count, "car")} for ${pluralize(filters.months, "month")}${place}${when}`;
  return `${pluralize(count, "car")} for rent${place}${when}`;
}

/** Turo's "book soon" nudge, shown only when it's true: some of these hosts raise prices at the last minute. */
function BookSoon({ cars, filters }: { cars: ListedVehicle[]; filters: SearchFilters }) {
  if (!filters.dates || isLastMinute(zonedInstant(filters.dates.from))) return null;
  if (!cars.some((car) => car.last_minute_boost_pct > 0)) return null;
  return (
    <Tile tone="lilac" className="flex items-center justify-between gap-4 rounded-[24px] py-4">
      <span className="flex flex-col gap-0.5">
        <span className="text-[17px] font-extrabold">Book soon to avoid higher prices</span>
        <span className="text-[15px]">Some of these hosts charge more for trips booked less than a day before pick-up.</span>
      </span>
      <Hourglass className="size-7 shrink-0" strokeWidth={1.75} />
    </Tile>
  );
}

/** The current URL with the filters dropped, keeping where and when. */
function withoutFilters(raw: Record<string, string>) {
  const params = new URLSearchParams(raw);
  for (const key of FILTER_KEYS) params.delete(key);
  const qs = params.toString();
  return qs ? `/search?${qs}` : "/search";
}

/** The current URL showing the other view. */
function viewHref(raw: Record<string, string>, view: View) {
  const params = new URLSearchParams(raw);
  if (view === "map") params.set("view", "map");
  else params.delete("view");
  const qs = params.toString();
  return qs ? `/search?${qs}` : "/search";
}

function ViewToggle({ raw, view }: { raw: Record<string, string>; view: View }) {
  const options = [
    { id: "list", label: "List", icon: List },
    { id: "map", label: "Map", icon: MapIcon },
  ] as const;
  return (
    <nav aria-label="View" className="flex shrink-0 gap-1 rounded-[14px] bg-white p-1">
      {options.map(({ id, label, icon: Icon }) => (
        <Link
          key={id}
          href={viewHref(raw, id)}
          scroll={false}
          aria-current={view === id ? "page" : undefined}
          className={cn(
            "flex h-9 items-center gap-1.5 rounded-[10px] px-3 text-[15px] font-semibold transition-colors",
            view === id ? "bg-ink text-white" : "text-ink hover:bg-board"
          )}
        >
          <Icon className="size-[18px]" strokeWidth={2} />
          {label}
        </Link>
      ))}
    </nav>
  );
}

async function Results({ filters, raw, view }: { filters: SearchFilters; raw: Record<string, string>; view: View }) {
  const [cars, { userId, saved }] = await Promise.all([loadCars(filters), createClient().then(loadFavorites)]);

  if (!cars.length) {
    const filtered = hasFilters(filters);
    return (
      <EmptyState
        icon={filtered ? <SearchX /> : <CalendarSearch />}
        title={filtered ? "No cars match those filters" : filters.dates ? "Nothing free for those dates" : "No cars here yet"}
        body={
          filtered
            ? "Loosen a filter or two and there may be more."
            : filters.dates
              ? "Every car nearby is booked or the host needs more notice. Try other dates or a wider area."
              : "Cascade is new in Seattle, so there aren't many cars yet. Try a wider area."
        }
        action={
          filtered || !filters.dates ? (
            <Button asChild>
              <Link href={filtered ? withoutFilters(raw) : "/search"}>
                {filtered ? "Clear filters" : "See every car"}
              </Link>
            </Button>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button asChild>
                <Link href="/search">Try other dates</Link>
              </Button>
              <Button asChild variant="outline">
                <Link href="/contact">Ask us — we may be able to help</Link>
              </Button>
            </div>
          )
        }
      />
    );
  }

  const title = (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="headline my-1 text-[30px] sm:text-[40px]">{heading(cars.length, filters)}</h1>
          <p className="text-[15px] text-slate">These cars are parked in and around {placeName(filters)}.</p>
        </div>
        <div className="flex items-center gap-2">
          <SortMenu />
          <ViewToggle raw={raw} view={view} />
        </div>
      </div>
      <BookSoon cars={cars} filters={filters} />
    </>
  );

  if (view === "map") {
    const card = (car: (typeof cars)[number]) => (
      <VehicleCard
        vehicle={car}
        dates={filters.dates}
        fromTime={filters.fromTime}
        untilTime={filters.untilTime}
        months={filters.months}
        layout="compact"
        favorite={{ userId, saved: saved.has(car.id) }}
        distanceMi={distanceFrom(filters, car)}
      />
    );
    return (
      <div className="flex flex-col gap-3">
        {title}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:items-start">
          <SearchMap
            pins={mapPins(cars)}
            cards={Object.fromEntries(cars.map((car) => [car.id, card(car)]))}
            className="-mx-4 h-[68svh] min-h-[420px] sm:mx-0 lg:sticky lg:top-4 lg:order-2 lg:h-[calc(100svh-2rem)]"
          />
          <div className="flex flex-col gap-2 lg:order-1">
            {cars.map((car) => (
              <div key={car.id}>{card(car)}</div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {title}
      <div className="grid gap-3 xl:grid-cols-2">
        {cars.map((car, i) => (
          <VehicleCard
            key={car.id}
            vehicle={car}
            dates={filters.dates}
            fromTime={filters.fromTime}
            untilTime={filters.untilTime}
            months={filters.months}
            layout="row"
            priority={i < 2}
            favorite={{ userId, saved: saved.has(car.id) }}
            distanceMi={distanceFrom(filters, car)}
          />
        ))}
      </div>
      {filters.dates && (
        <Tile tone="butter" className="flex flex-wrap items-center justify-between gap-3 rounded-[24px] py-4">
          <span className="text-[15px]">
            That&apos;s every car free for these dates. Prices include tax.
          </span>
          <Link href={filters.where ? `/search?where=${encodeURIComponent(filters.where)}` : "/search"} className="text-[15px] font-extrabold hover:text-cobalt">
            Try other dates
          </Link>
        </Tile>
      )}
    </div>
  );
}

export default async function SearchPage({ searchParams }: PageProps<"/search">) {
  const raw = Object.fromEntries(
    Object.entries(await searchParams).flatMap(([k, v]) => (typeof v === "string" ? [[k, v]] : []))
  );
  const filters = parseSearchParams(raw);
  const view: View = raw.view === "map" ? "map" : "list";
  const keep = Object.fromEntries(
    Object.entries(raw).filter(([k]) => FILTER_KEYS.includes(k) || k === "sort" || k === "view")
  );
  const dateless = !filters.dates && !filters.months;

  return (
    <Container className="flex flex-col gap-4 pt-5 pb-16">
      <SearchForm
        key={`${filters.where}|${filters.nearSea}|${filters.dates?.from}|${filters.dates?.until}|${filters.months}|${filters.fromTime}|${filters.untilTime}`}
        where={filters.where ?? (filters.nearSea ? AIRPORT.name : "")}
        initialGeo={
          filters.lat && filters.lng
            ? { lat: filters.lat, lng: filters.lng }
            : filters.nearSea && !filters.where
              ? { lat: AIRPORT.lat, lng: AIRPORT.lng }
              : undefined
        }
        from={filters.dates?.from}
        until={filters.dates?.until}
        fromTime={filters.fromTime}
        untilTime={filters.untilTime}
        months={filters.months}
        dateless={dateless}
        keep={keep}
        size="md"
      />
      <Suspense fallback={<div className="h-11" />}>
        <Filters />
      </Suspense>
      <Tile tone="sky" className="flex items-start gap-4">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-[12px] bg-white/60">
          <PlaneLanding className="size-5" strokeWidth={1.75} />
        </span>
        <span className="flex flex-col gap-0.5">
          <span className="text-[17px] font-extrabold">Pickup is easy — we meet you at the car</span>
          <span className="text-[15px] leading-snug opacity-70">We deliver to the SeaTac Airport parking garage or the DoubleTree by Hilton SeaTac. No rental counter, no shuttle, no queue — text us when you land and your car is waiting.</span>
        </span>
      </Tile>
      {dateless && (
        <div className="flex items-center gap-3 rounded-[20px] bg-sky px-4 py-3 text-[15px] text-sky-ink">
          <CalendarSearch className="size-5 shrink-0 opacity-70" strokeWidth={1.75} />
          Add your dates to see exact totals and live availability.
        </div>
      )}
      <Suspense key={JSON.stringify(raw)} fallback={<VehicleGridSkeleton layout="row" count={4} />}>
        <Results filters={filters} raw={raw} view={view} />
      </Suspense>
    </Container>
  );
}
