import { redirect } from "next/navigation";
import Link from "next/link";
import { CarFront } from "lucide-react";
import { createClient, getUser } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { settleTripStatuses } from "@/lib/trips";
import { hostEarningsCents, tripDays } from "@/lib/pricing";
import { tripStatus } from "@/lib/trip-status";
import { cn, formatCurrency, formatDay, formatTime12, relativeDays, toDateKey } from "@/lib/utils";
import { PageTitle } from "@/components/kit";
import { RequestFull } from "@/components/host/RequestCard";
import { TripTabs, type TripView } from "@/components/host/TripTabs";
import { firstName } from "@/components/host/bits";
import {
  answerBy,
  isRequest,
  loadConversationFinder,
  loadHostTrips,
  type HostTrip,
} from "@/components/host/data";

export const instant = false;
export const metadata = { title: "Trips" };

const VIEWS: TripView[] = ["requests", "upcoming", "active"];

export default async function HostTripsPage({ searchParams }: PageProps<"/host/trips">) {
  const supabase = await createClient();
  const user = await getUser();
  if (!user) redirect("/login?redirectTo=/host/trips");

  await settleTripStatuses(user.id);
  const [trips, findConversation, { show }] = await Promise.all([
    loadHostTrips(supabase, user.id, ["pending", "approved", "active"]),
    loadConversationFinder(supabase, user.id),
    searchParams,
  ]);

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

  const requests = trips.filter(isRequest).sort((a, b) => answerBy(a).getTime() - answerBy(b).getTime());
  const upcoming = trips.filter((t) => t.status === "approved" && t.payment_status === "captured");
  const active = trips.filter((t) => t.status === "active");
  const counts = { requests: requests.length, upcoming: upcoming.length, active: active.length };

  const view: TripView = VIEWS.includes(show as TripView)
    ? (show as TripView)
    : requests.length
      ? "requests"
      : active.length
        ? "active"
        : "upcoming";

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
            requests.map((trip) => <RequestFull key={trip.id} trip={trip} conversation={findConversation(trip)} />)
          )}
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,320px),1fr))] gap-4">
            <UpcomingList trips={upcoming.slice(0, 3)} more={upcoming.length - 3} plates={plates} />
            <OnTheRoad trips={active} plates={plates} />
          </div>
        </>
      )}
      {view === "upcoming" && <UpcomingList trips={upcoming} plates={plates} />}
      {view === "active" && <OnTheRoad trips={active} plates={plates} />}
    </div>
  );
}

/** "Today" / "Tomorrow" / "Tue Dec 28" */
function dayHeader(iso: string): string {
  const rel = relativeDays(iso);
  if (rel === "Today" || rel === "Tomorrow") return rel;
  return formatDay(iso);
}

/** Groups items by calendar day of a key date, preserving order. */
function groupByDay<T>(items: T[], key: (t: T) => string): Array<{ header: string; trips: T[] }> {
  const result: Array<{ header: string; trips: T[] }> = [];
  const index = new Map<string, number>();
  for (const item of items) {
    const dk = toDateKey(key(item));
    if (!index.has(dk)) {
      index.set(dk, result.length);
      result.push({ header: dayHeader(key(item)), trips: [] });
    }
    result[index.get(dk)!].trips.push(item);
  }
  return result;
}

function TripLine({ trip, detail, plates }: { trip: HostTrip; detail: string; plates: Map<string, string> }) {
  const status = tripStatus(trip, "host");
  const v = trip.vehicle;
  const plate = trip.vehicle_id ? plates.get(trip.vehicle_id) : undefined;
  const carLabel = v
    ? `${v.year} ${v.model}${plate ? ` · ${plate}` : ""}`
    : "Car";
  return (
    <Link href={`/host/trips/${trip.id}`} className="flex items-center gap-3 rounded-[18px] bg-board p-3.5 hover:bg-line">
      <span aria-hidden className={cn("w-2 self-stretch rounded-[4px]", trip.status === "active" ? "bg-cobalt" : "bg-ink")} />
      <span className="min-w-0 flex-1">
        <span className="block text-base font-extrabold">
          {firstName(trip.guest?.full_name)} · {carLabel}
        </span>
        <span className="text-sm text-slate">
          {detail} · {status.label.toLowerCase()}
        </span>
      </span>
      <span className="figures shrink-0 text-right">
        <span className="block text-base font-extrabold">{formatCurrency(hostEarningsCents(trip.subtotal_cents))}</span>
        <span className="text-[13px] text-slate">to you</span>
      </span>
    </Link>
  );
}

function UpcomingList({ trips, more = 0, plates }: { trips: HostTrip[]; more?: number; plates: Map<string, string> }) {
  const groups = groupByDay(trips, (t) => t.starts_at);
  return (
    <section className="flex flex-col gap-3 rounded-[30px] bg-white p-5 sm:p-6">
      <h2 className="text-[26px]">Upcoming</h2>
      {trips.length === 0 ? (
        <p className="rounded-[18px] bg-board p-3.5 text-[15px] text-slate">No confirmed trips coming up.</p>
      ) : (
        groups.map((group) => (
          <div key={group.header} className="flex flex-col gap-2">
            <span className="text-[13px] font-semibold text-slate">{group.header}</span>
            {group.trips.map((t) => (
              <TripLine key={t.id} trip={t} detail={`Pick-up · ${formatTime12(t.starts_at)}`} plates={plates} />
            ))}
          </div>
        ))
      )}
      {more > 0 && (
        <Link href="/host/trips?show=upcoming" className="text-[15px] font-bold hover:text-cobalt">
          {more} more
        </Link>
      )}
    </section>
  );
}

function OnTheRoad({ trips, plates }: { trips: HostTrip[]; plates: Map<string, string> }) {
  if (trips.length === 0) {
    return (
      <section className="flex flex-col justify-center gap-3 rounded-[30px] bg-mint p-5 text-ink sm:p-6">
        <CarFront className="size-9" strokeWidth={1.75} />
        <h2 className="text-[26px]">Nobody&apos;s on the road</h2>
        <p className="text-[15px] text-mint-ink">
          When a trip starts it shows here with the return time and miles allowed.
        </p>
      </section>
    );
  }
  const groups = groupByDay(trips, (t) => t.ends_at);
  return (
    <section className="flex flex-col gap-3 rounded-[30px] bg-mint p-5 text-ink sm:p-6">
      <h2 className="text-[26px]">On the road</h2>
      {groups.map((group) => (
        <div key={group.header} className="flex flex-col gap-2">
          <span className="text-[13px] font-semibold text-ink/60">{group.header}</span>
          {group.trips.map((t) => (
            <TripLine
              key={t.id}
              trip={t}
              detail={`Back · ${formatTime12(t.ends_at)} · ${t.distance_included_mi * tripDays(t.starts_at, t.ends_at)} mi`}
              plates={plates}
            />
          ))}
        </div>
      ))}
    </section>
  );
}
