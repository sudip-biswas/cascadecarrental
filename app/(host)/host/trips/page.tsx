import { redirect } from "next/navigation";
import Link from "next/link";
import { createClient, getUser } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { settleTripStatuses } from "@/lib/trips";
import {
  cn,
  formatDate,
  formatDateShort,
  formatTime12,
  relativeDays,
  toDateKey,
  TIME_ZONE,
} from "@/lib/utils";
import { toneClass } from "@/components/kit";
import { PageTitle } from "@/components/kit";
import { RequestFull } from "@/components/host/RequestCard";
import { TripTabs, type TripView } from "@/components/host/TripTabs";
import { CarPhoto, coverUrl, firstName, toneFor } from "@/components/host/bits";
import { VehicleFilter } from "@/components/host/VehicleFilter";
import {
  answerBy,
  isRequest,
  loadConversationFinder,
  loadHostTrips,
  type HostTrip,
} from "@/components/host/data";

export const instant = false;
export const metadata = { title: "Trips" };

const VIEWS: TripView[] = ["requests", "booked", "history"];
const HISTORY_STATUSES = ["completed", "cancelled_guest", "cancelled_host"] as const;
const HISTORY_PAGE_SIZE = 50;

// ---------------------------------------------------------------------------
// Booked event stream
// ---------------------------------------------------------------------------

type TripEvent = { kind: "start" | "end"; at: string; trip: HostTrip };

function buildEvents(trips: HostTrip[]): TripEvent[] {
  const todayKey = toDateKey(new Date());
  const events: TripEvent[] = [];
  for (const trip of trips) {
    // Hide past start events — the trip is already under way, not actionable.
    if (toDateKey(trip.starts_at) >= todayKey) {
      events.push({ kind: "start", at: trip.starts_at, trip });
    }
    // Always show end events for active trips (overdue returns stay at the top),
    // plus any future end event.
    if (trip.status === "active" || toDateKey(trip.ends_at) >= todayKey) {
      events.push({ kind: "end", at: trip.ends_at, trip });
    }
  }
  return events.sort((a, b) => a.at.localeCompare(b.at));
}

function groupByDay(events: TripEvent[]): Array<{ dateKey: string; events: TripEvent[] }> {
  const result: Array<{ dateKey: string; events: TripEvent[] }> = [];
  const index = new Map<string, number>();
  for (const ev of events) {
    const dk = toDateKey(ev.at);
    if (!index.has(dk)) {
      index.set(dk, result.length);
      result.push({ dateKey: dk, events: [] });
    }
    result[index.get(dk)!].events.push(ev);
  }
  return result;
}

/** "Today · Sunday, December 27, 2026" or "Sunday, December 27, 2026" */
function fullDayHeader(dateKey: string): string {
  const rel = relativeDays(dateKey);
  const full = new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: TIME_ZONE,
  }).format(new Date(`${dateKey}T12:00:00`));
  if (rel === "Today") return `Today · ${full}`;
  if (rel === "Tomorrow") return `Tomorrow · ${full}`;
  return full;
}

// ---------------------------------------------------------------------------
// History helpers
// ---------------------------------------------------------------------------

/** Groups completed/cancelled trips by the Seattle calendar month of ends_at.
 *  Trips must already be sorted by ends_at descending. */
function groupByMonth(trips: HostTrip[]): Array<{ monthKey: string; trips: HostTrip[] }> {
  const result: Array<{ monthKey: string; trips: HostTrip[] }> = [];
  const index = new Map<string, number>();
  for (const trip of trips) {
    const mk = toDateKey(trip.ends_at).slice(0, 7); // "2026-12"
    if (!index.has(mk)) {
      index.set(mk, result.length);
      result.push({ monthKey: mk, trips: [] });
    }
    result[index.get(mk)!].trips.push(trip);
  }
  return result;
}

/** "December 2026" */
function monthHeader(monthKey: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    year: "numeric",
    timeZone: TIME_ZONE,
  }).format(new Date(`${monthKey}-15T20:00:00Z`)); // noon Pacific
}

/** "Dec 25 – Dec 27" or "Dec 25, 2026 – Jan 1, 2027" for year-spanning trips. */
function historyDateRange(start: string, end: string): string {
  const startYear = toDateKey(start).slice(0, 4);
  const endYear = toDateKey(end).slice(0, 4);
  if (startYear !== endYear) {
    return `${formatDate(start)} – ${formatDate(end)}`;
  }
  return `${formatDateShort(start)} – ${formatDateShort(end)}`;
}

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

function EventCard({ event, plates }: { event: TripEvent; plates: Map<string, string> }) {
  const { kind, at, trip } = event;
  const v = trip.vehicle;
  const plate = trip.vehicle_id ? plates.get(trip.vehicle_id) : undefined;
  const carName = v ? [v.make, v.model, v.trim, v.year].filter(Boolean).join(" ") : "Car";
  const photo = coverUrl(v?.vehicle_images);
  const reservationCode = `#${trip.id.slice(0, 8).toUpperCase()}`;
  const isStart = kind === "start";

  return (
    <Link
      href={`/host/trips/${trip.id}`}
      className="flex items-start gap-3 rounded-[18px] bg-board p-3.5 hover:bg-line"
    >
      <div className="min-w-0 flex-1">
        <span
          className={cn(
            "mb-1.5 inline-block rounded-full px-2.5 py-0.5 text-[13px] font-semibold",
            isStart ? "bg-mint text-mint-ink" : "bg-peach text-peach-ink"
          )}
        >
          {isStart ? `Starting at ${formatTime12(at)}` : `Ending at ${formatTime12(at)}`}
        </span>
        <p className="text-base font-extrabold leading-snug">{carName}</p>
        <p className="mt-0.5 truncate text-[13px] text-slate">{trip.pickup_location}</p>
        <p className="mt-0.5 text-[13px] text-slate">
          {firstName(trip.guest?.full_name)} · {reservationCode}
        </p>
        {isStart && trip.guest && !trip.guest.driving_license_verified && (
          <p className="mt-1 text-[12px] font-semibold text-peach-ink">Licence not checked</p>
        )}
      </div>
      <div className="flex shrink-0 flex-col items-center gap-1">
        <CarPhoto src={photo} alt={carName} sizes="80px" className="h-14 w-20 rounded-[12px]" />
        {plate && <p className="text-[12px] text-slate">{plate}</p>}
      </div>
    </Link>
  );
}

function HistoryCard({ trip, plates }: { trip: HostTrip; plates: Map<string, string> }) {
  const v = trip.vehicle;
  const plate = trip.vehicle_id ? plates.get(trip.vehicle_id) : undefined;
  const carName = v ? [v.make, v.model, v.trim, v.year].filter(Boolean).join(" ") : "Car";
  const photo = coverUrl(v?.vehicle_images);
  const reservationCode = `#${trip.id.slice(0, 8).toUpperCase()}`;
  const isCancelled = trip.status === "cancelled_guest" || trip.status === "cancelled_host";
  const dateRange = historyDateRange(trip.starts_at, trip.ends_at);

  // Cancellation line — uses dedicated cancelled_at field.
  let guestLine: React.ReactNode;
  if (isCancelled) {
    const who = trip.status === "cancelled_guest" ? firstName(trip.guest?.full_name) : "You";
    const when = trip.cancelled_at ? ` on ${formatDateShort(trip.cancelled_at)}` : "";
    guestLine = <p className="mt-0.5 text-[13px] text-slate">{who} cancelled{when}</p>;
  } else {
    const tone = toneFor(trip.guest?.id ?? trip.guest_id ?? "?");
    guestLine = (
      <p className="mt-0.5 flex items-center gap-1.5 text-[13px] text-slate">
        <span
          className={cn(
            "inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[5px] text-[10px] font-extrabold",
            toneClass[tone]
          )}
        >
          {(trip.guest?.full_name?.trim()[0] ?? "?").toUpperCase()}
        </span>
        {firstName(trip.guest?.full_name)} · {reservationCode}
      </p>
    );
  }

  return (
    <Link
      href={`/host/trips/${trip.id}`}
      className={cn(
        "flex items-start gap-3 rounded-[18px] p-3.5 hover:bg-line",
        isCancelled ? "bg-line" : "bg-board"
      )}
    >
      <div className="min-w-0 flex-1">
        <p className={cn("text-[13px] font-semibold", isCancelled && "text-slate line-through")}>
          {dateRange}
        </p>
        <p className={cn("text-base font-extrabold leading-snug", isCancelled && "text-slate")}>
          {carName}
        </p>
        {guestLine}
      </div>
      <div className="flex shrink-0 flex-col items-center gap-1">
        <CarPhoto
          src={photo}
          alt={carName}
          sizes="80px"
          className={cn("h-14 w-20 rounded-[12px]", isCancelled && "opacity-50")}
        />
        {plate && <p className="text-[12px] text-slate">{plate}</p>}
      </div>
    </Link>
  );
}

function BookedStream({
  groups,
  plates,
}: {
  groups: Array<{ dateKey: string; events: TripEvent[] }>;
  plates: Map<string, string>;
}) {
  if (groups.length === 0) {
    return (
      <p className="rounded-[18px] bg-board p-3.5 text-[15px] text-slate">No booked trips yet.</p>
    );
  }
  return (
    <div className="flex flex-col gap-5">
      {groups.map((group) => (
        <div key={group.dateKey} className="flex flex-col gap-2">
          <span className="text-[13px] font-semibold text-slate">{fullDayHeader(group.dateKey)}</span>
          {group.events.map((ev) => (
            <EventCard key={`${ev.kind}-${ev.trip.id}`} event={ev} plates={plates} />
          ))}
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Plate fetch helper (reusable for booked and history)
// ---------------------------------------------------------------------------

async function fetchPlates(vehicleIds: string[]): Promise<Map<string, string>> {
  const plates = new Map<string, string>();
  if (vehicleIds.length === 0) return plates;
  try {
    const admin = createAdminClient();
    const { data: vs, error } = await admin
      .from("vehicles")
      .select("id, license_plate")
      .in("id", vehicleIds);
    if (error) console.error("[host/trips plates] admin fetch failed:", error.message);
    for (const v of vs ?? []) if (v.license_plate) plates.set(v.id, v.license_plate);
  } catch (err) {
    console.error("[host/trips plates] admin fetch threw:", err);
  }
  return plates;
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default async function HostTripsPage({ searchParams }: PageProps<"/host/trips">) {
  const supabase = await createClient();
  const user = await getUser();
  if (!user) redirect("/login?redirectTo=/host/trips");

  await settleTripStatuses(user.id);

  const params = await searchParams;
  const { show, vehicle: vehicleParam, count: countParam } = params;

  // Legacy ?show=upcoming / ?show=active gracefully map to "booked".
  const resolvedShow = show === "upcoming" || show === "active" ? "booked" : show;

  // Always load active/booked/request trips — needed for counts + default view logic.
  const [trips, findConversation] = await Promise.all([
    loadHostTrips(supabase, user.id, ["pending", "approved", "active"]),
    loadConversationFinder(supabase, user.id),
  ]);

  const requests = trips
    .filter(isRequest)
    .sort((a, b) => answerBy(a).getTime() - answerBy(b).getTime());

  const booked = trips.filter(
    (t) => (t.status === "approved" && t.payment_status === "captured") || t.status === "active"
  );

  const counts = { requests: requests.length, booked: booked.length };

  const view: TripView = VIEWS.includes(resolvedShow as TripView)
    ? (resolvedShow as TripView)
    : requests.length
      ? "requests"
      : "booked";

  const selectedVehicle = typeof vehicleParam === "string" ? vehicleParam : null;

  // ---- Booked view data ----

  const bookedVehicleOptions = [
    ...new Map(
      booked
        .filter((t) => t.vehicle)
        .map((t) => [
          t.vehicle!.id,
          { id: t.vehicle!.id, make: t.vehicle!.make, model: t.vehicle!.model, year: t.vehicle!.year },
        ])
    ).values(),
  ];

  const filteredBooked = selectedVehicle
    ? booked.filter((t) => t.vehicle_id === selectedVehicle)
    : booked;

  const bookedPlates =
    view !== "history"
      ? await fetchPlates([...new Set(trips.map((t) => t.vehicle_id).filter(Boolean) as string[])])
      : new Map<string, string>();

  // ---- History view data (loaded only when active) ----

  let historyTrips: HostTrip[] = [];
  let historyPlates = new Map<string, string>();
  let historyGroups: Array<{ monthKey: string; trips: HostTrip[] }> = [];
  let hasMore = false;
  let historyCount = HISTORY_PAGE_SIZE;
  let historyVehicleOptions: { id: string; make: string; model: string; year: number }[] = [];

  if (view === "history") {
    historyTrips = await loadHostTrips(supabase, user.id, [
      ...HISTORY_STATUSES,
    ] as Parameters<typeof loadHostTrips>[2]);

    // Sort ends_at descending — newest ended trip first.
    historyTrips.sort((a, b) => b.ends_at.localeCompare(a.ends_at));

    historyVehicleOptions = [
      ...new Map(
        historyTrips
          .filter((t) => t.vehicle)
          .map((t) => [
            t.vehicle!.id,
            { id: t.vehicle!.id, make: t.vehicle!.make, model: t.vehicle!.model, year: t.vehicle!.year },
          ])
      ).values(),
    ];

    const filteredHistory = selectedVehicle
      ? historyTrips.filter((t) => t.vehicle_id === selectedVehicle)
      : historyTrips;

    historyCount = Math.max(HISTORY_PAGE_SIZE, parseInt(typeof countParam === "string" ? countParam : "0") || 0);
    hasMore = filteredHistory.length > historyCount;
    const pagedHistory = filteredHistory.slice(0, historyCount);

    historyGroups = groupByMonth(pagedHistory);
    historyPlates = await fetchPlates([
      ...new Set(historyTrips.map((t) => t.vehicle_id).filter(Boolean) as string[]),
    ]);
  }

  return (
    <div className="flex flex-col gap-4">
      <PageTitle title="Trips" action={<TripTabs current={view} counts={counts} />} />

      {view === "requests" && (
        <>
          {requests.length === 0 ? (
            <p className="rounded-[30px] bg-white p-6 text-base text-slate">
              No requests waiting. When a guest asks to book, you&apos;ll answer here.
            </p>
          ) : (
            requests.map((trip) => (
              <RequestFull key={trip.id} trip={trip} conversation={findConversation(trip)} />
            ))
          )}
          {booked.length > 0 && (
            <section className="flex flex-col gap-3 rounded-[30px] bg-white p-5 sm:p-6">
              <h2 className="text-[26px]">Booked</h2>
              <BookedStream groups={groupByDay(buildEvents(booked))} plates={bookedPlates} />
            </section>
          )}
        </>
      )}

      {view === "booked" && (
        <section className="flex flex-col gap-4 rounded-[30px] bg-white p-5 sm:p-6">
          {bookedVehicleOptions.length > 1 && (
            <VehicleFilter vehicles={bookedVehicleOptions} selected={selectedVehicle} view="booked" />
          )}
          <BookedStream groups={groupByDay(buildEvents(filteredBooked))} plates={bookedPlates} />
        </section>
      )}

      {view === "history" && (
        <section className="flex flex-col gap-4 rounded-[30px] bg-white p-5 sm:p-6">
          {historyVehicleOptions.length > 1 && (
            <VehicleFilter vehicles={historyVehicleOptions} selected={selectedVehicle} view="history" />
          )}
          {historyGroups.length === 0 ? (
            <p className="rounded-[18px] bg-board p-3.5 text-[15px] text-slate">No completed trips yet.</p>
          ) : (
            <div className="flex flex-col gap-6">
              {historyGroups.map((group) => (
                <div key={group.monthKey} className="flex flex-col gap-2">
                  <span className="text-[13px] font-semibold text-slate">{monthHeader(group.monthKey)}</span>
                  {group.trips.map((trip) => (
                    <HistoryCard key={trip.id} trip={trip} plates={historyPlates} />
                  ))}
                </div>
              ))}
              {hasMore && (
                <Link
                  href={`/host/trips?show=history${selectedVehicle ? `&vehicle=${selectedVehicle}` : ""}&count=${historyCount + HISTORY_PAGE_SIZE}`}
                  className="text-[15px] font-bold hover:text-cobalt"
                >
                  Show more
                </Link>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
