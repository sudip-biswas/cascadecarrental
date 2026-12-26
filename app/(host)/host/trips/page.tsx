import { redirect } from "next/navigation";
import Link from "next/link";
import { createClient, getUser } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { settleTripStatuses } from "@/lib/trips";
import { cn, formatTime12, relativeDays, toDateKey, TIME_ZONE } from "@/lib/utils";
import { PageTitle } from "@/components/kit";
import { RequestFull } from "@/components/host/RequestCard";
import { TripTabs, type TripView } from "@/components/host/TripTabs";
import { CarPhoto, coverUrl, firstName } from "@/components/host/bits";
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

const VIEWS: TripView[] = ["requests", "booked"];

// ---------------------------------------------------------------------------
// Event stream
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
// Page
// ---------------------------------------------------------------------------

export default async function HostTripsPage({ searchParams }: PageProps<"/host/trips">) {
  const supabase = await createClient();
  const user = await getUser();
  if (!user) redirect("/login?redirectTo=/host/trips");

  await settleTripStatuses(user.id);
  const [trips, findConversation, params] = await Promise.all([
    loadHostTrips(supabase, user.id, ["pending", "approved", "active"]),
    loadConversationFinder(supabase, user.id),
    searchParams,
  ]);

  const { show, vehicle: vehicleParam } = params;

  // Fetch plates server-side with the admin client (license_plate is grant-restricted).
  // On failure, degrade gracefully — never empty the list over a missing plate.
  const plates = new Map<string, string>();
  const vehicleIds = [...new Set(trips.map((t) => t.vehicle_id).filter(Boolean))];
  if (vehicleIds.length > 0) {
    try {
      const admin = createAdminClient();
      const { data: vs, error } = await admin
        .from("vehicles")
        .select("id, license_plate")
        .in("id", vehicleIds as string[]);
      if (error) console.error("[host/trips plates] admin fetch failed:", error.message);
      for (const v of vs ?? []) if (v.license_plate) plates.set(v.id, v.license_plate);
    } catch (err) {
      console.error("[host/trips plates] admin fetch threw:", err);
    }
  }

  const requests = trips
    .filter(isRequest)
    .sort((a, b) => answerBy(a).getTime() - answerBy(b).getTime());

  const booked = trips.filter(
    (t) => (t.status === "approved" && t.payment_status === "captured") || t.status === "active"
  );

  const counts = { requests: requests.length, booked: booked.length };

  // Legacy ?show=upcoming / ?show=active gracefully map to "booked".
  const resolvedShow = show === "upcoming" || show === "active" ? "booked" : show;
  const view: TripView = VIEWS.includes(resolvedShow as TripView)
    ? (resolvedShow as TripView)
    : requests.length
      ? "requests"
      : "booked";

  // Vehicle filter — unique vehicles in the booked stream.
  const vehicleOptions = [
    ...new Map(
      booked
        .filter((t) => t.vehicle)
        .map((t) => [
          t.vehicle!.id,
          { id: t.vehicle!.id, make: t.vehicle!.make, model: t.vehicle!.model, year: t.vehicle!.year },
        ])
    ).values(),
  ];
  const selectedVehicle = typeof vehicleParam === "string" ? vehicleParam : null;
  const filteredBooked = selectedVehicle
    ? booked.filter((t) => t.vehicle_id === selectedVehicle)
    : booked;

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
              <BookedStream groups={groupByDay(buildEvents(booked))} plates={plates} />
            </section>
          )}
        </>
      )}

      {view === "booked" && (
        <section className="flex flex-col gap-4 rounded-[30px] bg-white p-5 sm:p-6">
          {vehicleOptions.length > 1 && (
            <VehicleFilter vehicles={vehicleOptions} selected={selectedVehicle} />
          )}
          <BookedStream groups={groupByDay(buildEvents(filteredBooked))} plates={plates} />
        </section>
      )}
    </div>
  );
}
