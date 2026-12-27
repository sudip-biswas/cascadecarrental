import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowRight,
  BadgeCheck,
  Ban,
  CalendarDays,
  Car,
  Check,
  CircleDollarSign,
  ClipboardList,
  Landmark,
  MapPin,
  ShieldCheck,
  Sliders,
  Sparkles,
  Star,
  UserRound,
} from "lucide-react";
import { getUser, createClient } from "@/lib/supabase/server";
import {
  HOST_SHARE,
  PROTECTION_DAILY_CENTS,
  PROTECTION_PLAN_NAMES,
  PROTECTION_OUT_OF_POCKET,
} from "@/lib/pricing";
import { ELIGIBILITY, EXCLUDED_TYPES, LIMITS } from "@/lib/listing-limits";
import { Container } from "@/components/kit";
import { Button } from "@/components/ui/button";
import { EarningsCalculator } from "@/components/host/EarningsCalculator";
import { Faq } from "@/components/seo/Faq";
import { OPEN_GRAPH } from "@/lib/site";
import { formatPrice } from "@/lib/utils";

export const metadata: Metadata = {
  title: "List your car with Cascade | Earn in Seattle",
  description: `Earn money renting your car in Seattle. Keep ${HOST_SHARE * 100}% of every trip. Free to list — set your own price, availability, and rules.`,
  alternates: { canonical: "/become-a-host" },
  openGraph: { ...OPEN_GRAPH, title: "List your car with Cascade | Earn in Seattle", url: "/become-a-host" },
};

function median(arr: number[]): number {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? Math.round((s[m - 1] + s[m]) / 2) : s[m];
}

const HOW_IT_WORKS = [
  {
    icon: UserRound,
    step: "1",
    title: "Create a free account",
    body: "Sign up at cascadecarrental.com in a minute. No listing fee, no credit card — ever.",
  },
  {
    icon: Car,
    step: "2",
    title: "List your car",
    body: "Walk through the five-step wizard: enter your VIN (it auto-fills make, model, year, and type), upload at least three photos, set your daily price, and choose your availability rules — trip minimums, advance notice, and whether to allow instant booking.",
  },
  {
    icon: CalendarDays,
    step: "3",
    title: "Get booked",
    body: "Guests pay through Cascade when they book. You'll get a notification for every booking request or instant book. You can accept or decline requests before the trip starts.",
  },
  {
    icon: CircleDollarSign,
    step: "4",
    title: "Get paid",
    body: `Your ${HOST_SHARE * 100}% share of the rental subtotal is transferred to your connected bank account after each trip completes. Connect your bank through the host dashboard before your first trip.`,
  },
];

const WHY_HOST = [
  {
    icon: CircleDollarSign,
    tone: "bg-mint text-mint-ink",
    title: `Keep ${HOST_SHARE * 100}%, always`,
    body: "No listing fee and no monthly subscription. Cascade keeps the other 20% — that covers the platform, payments, and protection processing.",
  },
  {
    icon: Sliders,
    tone: "bg-sky text-sky-ink",
    title: "Your car, your rules",
    body: "You set the daily price, the included miles, the advance notice period, and the minimum and maximum trip length. Block any dates from the host calendar.",
  },
  {
    icon: MapPin,
    tone: "bg-butter text-butter-ink",
    title: "SeaTac airport demand",
    body: "Cascade serves travelers flying into Seattle-Tacoma International Airport — a steady source of bookings for cars near the airport.",
  },
  {
    icon: ClipboardList,
    tone: "bg-lilac text-lilac-ink",
    title: "Host dashboard",
    body: "Manage every trip, approve or decline requests, track earnings, see the host calendar, and access the full booking history from one place.",
  },
];

const PROTECTION_PLANS = [
  {
    key: "basic" as const,
    color: "bg-board",
    guestOwes: `Up to $${PROTECTION_OUT_OF_POCKET.basic!.toLocaleString()}`,
  },
  {
    key: "standard" as const,
    color: "bg-sky text-sky-ink",
    guestOwes: `Up to $${PROTECTION_OUT_OF_POCKET.standard!.toLocaleString()}`,
  },
  {
    key: "premium" as const,
    color: "bg-mint text-mint-ink",
    guestOwes: "Nothing — full waiver",
    highlight: true,
  },
];

const FAQ_ITEMS = [
  {
    q: "How much does it cost to list my car?",
    a: "Nothing. Listing is free and there's no monthly fee. Cascade takes its share only when a guest pays for a trip.",
  },
  {
    q: "How much do I keep from each trip?",
    a: `You keep ${HOST_SHARE * 100}% of the rental subtotal (the base rental, any extras, and delivery fees). Tax and the guest's protection plan fee stay with Cascade.`,
  },
  {
    q: "Who sets the price?",
    a: `You set your own daily rate — anywhere from $${LIMITS.rateMinCents / 100} to $${LIMITS.rateMaxCents / 100} a day. You can also offer optional discounts for 3-day, weekly, two-week, three-week, and monthly rentals.`,
  },
  {
    q: "What happens if a guest damages my car?",
    a: "Every guest books a protection plan. Each plan sets the guest's out-of-pocket maximum. If there's damage, file a claim from your host dashboard after the trip, attach photos, and describe what happened. Cascade reviews any disputed charges and collects from the guest.",
  },
  {
    q: "Can I control when my car is available?",
    a: "Yes. You choose the advance notice period (how much lead time you need before pick-up), set a minimum and maximum trip length, and block any dates from the host calendar.",
  },
  {
    q: "Can I list more than one car?",
    a: "Yes. Each car gets its own listing, photos, price, and availability settings. Manage them all from the host vehicles page.",
  },
  {
    q: "How do guests find my car?",
    a: "Your listing appears in Cascade's search results, including the airport car rental page that serves SeaTac travelers, the main Seattle search, and category-specific pages like SUV rental and electric car rental.",
  },
];

export default async function BecomeAHostPage() {
  const supabase = await createClient();
  const user = await getUser();

  const ctaHref = user ? "/host/vehicles/new" : "/register?redirectTo=/host/vehicles/new";

  // Compute server-side median daily rate per vehicle type for the calculator.
  const { data: vehicleRates } = await supabase
    .from("vehicles")
    .select("vehicle_type, daily_rate_cents")
    .eq("status", "listed");

  const grouped: Record<string, number[]> = {};
  for (const v of vehicleRates ?? []) {
    (grouped[v.vehicle_type as string] ??= []).push(v.daily_rate_cents as number);
  }
  const medianRates: Record<string, number> = {};
  for (const [type, rates] of Object.entries(grouped)) {
    medianRates[type] = median(rates);
  }

  const pct = HOST_SHARE * 100;

  return (
    <main className="flex flex-col gap-16 pb-20">
      {/* ── Hero ─────────────────────────────────────────────────────────── */}
      <section className="bg-board">
        <Container className="flex flex-col gap-8 py-14 sm:py-20">
          <div className="flex max-w-[680px] flex-col gap-5">
            <h1 className="headline text-[clamp(44px,7vw,80px)] leading-none">
              List your car.
              <br />
              Keep {pct}%.
            </h1>
            <p className="max-w-[520px] text-[18px] leading-snug text-slate sm:text-[20px]">
              Put your parked car to work in Seattle. Set your own price, manage your own calendar — Cascade handles bookings, payments, and protection.
            </p>
            <div className="flex flex-wrap gap-3">
              <Button asChild size="lg" className="text-[17px]">
                <Link href={ctaHref}>
                  List your car
                  <ArrowRight className="ml-1 size-4" />
                </Link>
              </Button>
              <Button asChild size="lg" variant="outline" className="text-[17px]">
                <a href="#calculator">See what you could earn</a>
              </Button>
            </div>
          </div>

          {/* Quick-fact strip */}
          <div className="flex flex-wrap gap-3">
            {[
              `${pct}% paid to you`,
              "Free to list",
              "You set the price",
              "Instant or request booking",
            ].map((fact) => (
              <span
                key={fact}
                className="flex items-center gap-1.5 rounded-[12px] bg-white px-4 py-2 text-[15px] font-semibold"
              >
                <Check className="size-4 shrink-0 text-cascade-500" strokeWidth={2.5} />
                {fact}
              </span>
            ))}
          </div>
        </Container>
      </section>

      {/* ── Earnings calculator ───────────────────────────────────────────── */}
      <Container id="calculator">
        <div className="grid gap-10 lg:grid-cols-2 lg:items-start">
          <div className="flex flex-col gap-4">
            <h2 className="headline text-[clamp(32px,5vw,52px)] leading-tight">
              What could you earn?
            </h2>
            <p className="max-w-[460px] text-[17px] leading-snug text-slate">
              Pick your vehicle type and how many days you expect to be booked each month. The estimate uses the median daily rate of cars currently listed on Cascade.
            </p>
          </div>
          <div className="rounded-[28px] bg-white p-6 sm:p-8">
            <EarningsCalculator rates={medianRates} />
          </div>
        </div>
      </Container>

      {/* ── How it works ─────────────────────────────────────────────────── */}
      <Container>
        <div className="flex flex-col gap-8">
          <h2 className="headline text-[clamp(32px,5vw,52px)] leading-tight">How it works</h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {HOW_IT_WORKS.map(({ icon: Icon, step, title, body }) => (
              <div key={step} className="flex flex-col gap-4 rounded-[26px] bg-white p-5 sm:p-6">
                <div className="flex items-center gap-3">
                  <span className="flex size-11 shrink-0 items-center justify-center rounded-[13px] bg-ink text-white">
                    <Icon className="size-5" strokeWidth={1.75} />
                  </span>
                  <span className="text-[13px] font-extrabold uppercase tracking-widest text-slate">
                    Step {step}
                  </span>
                </div>
                <div>
                  <h3 className="mb-1.5 font-display text-[20px] font-extrabold leading-tight">{title}</h3>
                  <p className="text-[15px] leading-[1.5] text-slate">{body}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </Container>

      {/* ── Protection ────────────────────────────────────────────────────── */}
      <section className="bg-board py-14">
        <Container className="flex flex-col gap-8">
          <div className="flex flex-col gap-3">
            <h2 className="headline text-[clamp(32px,5vw,52px)] leading-tight">
              Every trip comes with protection
            </h2>
            <p className="max-w-[520px] text-[17px] leading-snug text-slate">
              Guests choose a protection plan at checkout. The plan sets the most they can owe for damage — Cascade collects the rest. No plan, no booking.
            </p>
          </div>

          {/* Plan cards */}
          <div className="grid gap-4 sm:grid-cols-3">
            {PROTECTION_PLANS.map(({ key, color, guestOwes, highlight }) => (
              <div
                key={key}
                className={`flex flex-col gap-3 rounded-[26px] p-5 sm:p-6 ${color}${highlight ? " ring-2 ring-ink" : ""}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-display text-[22px] font-extrabold">
                    {PROTECTION_PLAN_NAMES[key]}
                  </span>
                  {highlight && (
                    <span className="rounded-[8px] bg-ink px-2 py-1 text-[12px] font-extrabold text-white">
                      Most popular
                    </span>
                  )}
                </div>
                <span className="figures text-[28px] font-extrabold">
                  {formatPrice(PROTECTION_DAILY_CENTS[key])}
                  <span className="text-sm font-medium text-slate"> /day</span>
                </span>
                <div className="flex flex-col gap-1.5 text-[15px]">
                  <span className="font-semibold">Guest pays for damage:</span>
                  <span className="text-slate">{guestOwes}</span>
                </div>
              </div>
            ))}
          </div>

          {/* Hold + claims */}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex gap-4 rounded-[26px] bg-white p-5 sm:p-6">
              <span className="flex size-11 shrink-0 items-center justify-center rounded-[13px] bg-butter">
                <ShieldCheck className="size-5" strokeWidth={1.75} />
              </span>
              <div>
                <h3 className="mb-1 font-display text-[18px] font-extrabold">Security hold</h3>
                <p className="text-[15px] leading-[1.5] text-slate">
                  A $250 refundable hold is placed on the guest&apos;s card the day before pick-up. Waived when the guest books the Complete plan. Released 48 hours after the trip ends with no open charges.
                </p>
              </div>
            </div>
            <div className="flex gap-4 rounded-[26px] bg-white p-5 sm:p-6">
              <span className="flex size-11 shrink-0 items-center justify-center rounded-[13px] bg-sky">
                <ClipboardList className="size-5" strokeWidth={1.75} />
              </span>
              <div>
                <h3 className="mb-1 font-display text-[18px] font-extrabold">Claims process</h3>
                <p className="text-[15px] leading-[1.5] text-slate">
                  File a claim with photos from your host dashboard after the trip. If the guest doesn&apos;t respond within 3 days the charge is collected automatically. Cascade reviews any disputes.
                </p>
              </div>
            </div>
            <div className="flex gap-4 rounded-[26px] bg-white p-5 sm:p-6">
              <span className="flex size-11 shrink-0 items-center justify-center rounded-[13px] bg-mint">
                <Landmark className="size-5" strokeWidth={1.75} />
              </span>
              <div>
                <h3 className="mb-1 font-display text-[18px] font-extrabold">Platform payments only</h3>
                <p className="text-[15px] leading-[1.5] text-slate">
                  All money flows through Cascade — no cash, no chasing guests. Payment is authorized at booking and captured when the trip starts.
                </p>
              </div>
            </div>
            <div className="flex gap-4 rounded-[26px] bg-white p-5 sm:p-6">
              <span className="flex size-11 shrink-0 items-center justify-center rounded-[13px] bg-lilac">
                <Sparkles className="size-5" strokeWidth={1.75} />
              </span>
              <div>
                <h3 className="mb-1 font-display text-[18px] font-extrabold">Damage waivers</h3>
                <p className="text-[15px] leading-[1.5] text-slate">
                  Protection plans are damage waivers issued by Cascade Fleet LLC. They cap the guest&apos;s out-of-pocket — not liability to third parties. Review the terms for full details.
                </p>
              </div>
            </div>
          </div>
        </Container>
      </section>

      {/* ── Why host on Cascade ───────────────────────────────────────────── */}
      <Container>
        <div className="flex flex-col gap-8">
          <h2 className="headline text-[clamp(32px,5vw,52px)] leading-tight">
            Why host on Cascade
          </h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {WHY_HOST.map(({ icon: Icon, tone, title, body }) => (
              <div key={title} className="flex flex-col gap-4 rounded-[26px] bg-white p-5 sm:p-6">
                <span className={`flex size-11 items-center justify-center rounded-[13px] ${tone}`}>
                  <Icon className="size-5" strokeWidth={1.75} />
                </span>
                <div>
                  <h3 className="mb-1.5 font-display text-[20px] font-extrabold leading-tight">{title}</h3>
                  <p className="text-[15px] leading-[1.5] text-slate">{body}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </Container>

      {/* ── Eligibility ───────────────────────────────────────────────────── */}
      <Container>
        <div className="flex flex-col gap-6">
          <h2 className="headline text-[clamp(28px,4vw,44px)] leading-tight">
            What your car needs to qualify
          </h2>
          <p className="max-w-[520px] text-[17px] text-slate">
            Requirements come directly from the listing wizard.
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            {[
              {
                title: "Model year",
                detail: `${ELIGIBILITY.minModelYear} or newer — maximum 12 model years old. This updates automatically each year.`,
              },
              {
                title: "Odometer",
                detail: `Under ${ELIGIBILITY.maxMileage.toLocaleString()} miles at the time of listing.`,
              },
              {
                title: "Title",
                detail: "Clean title only — rebuilt, salvage, and other titles are not eligible.",
              },
              {
                title: "Fair market value",
                detail: `$${ELIGIBILITY.maxValueUsd.toLocaleString()} or less. Confirm at listing.`,
              },
              { title: "Seats", detail: `${LIMITS.seatsMin}–${LIMITS.seatsMax} seats` },
              { title: "Daily rate", detail: `$${LIMITS.rateMinCents / 100}–$${LIMITS.rateMaxCents / 100} a day` },
              { title: "License plate", detail: "Required — used to verify the listing is unique on Cascade" },
              { title: "Photos", detail: `At least ${LIMITS.photosToList} to go live` },
              { title: "Bank account", detail: "Connect a bank account via the host dashboard to receive payouts" },
            ].map(({ title, detail }) => (
              <div key={title} className="flex items-start gap-3 rounded-[18px] bg-white px-5 py-4">
                <BadgeCheck className="mt-0.5 size-5 shrink-0 text-cascade-500" strokeWidth={1.75} />
                <span className="flex flex-col gap-0.5">
                  <span className="font-semibold">{title}</span>
                  <span className="text-[15px] text-slate">{detail}</span>
                </span>
              </div>
            ))}
            <div className="col-span-full flex items-start gap-3 rounded-[18px] bg-peach px-5 py-4">
              <Ban className="mt-0.5 size-5 shrink-0 text-error" strokeWidth={1.75} />
              <span className="flex flex-col gap-0.5">
                <span className="font-semibold">Not eligible</span>
                <span className="text-[15px] text-slate">{EXCLUDED_TYPES}</span>
              </span>
            </div>
          </div>
        </div>
      </Container>

      {/* ── FAQ ──────────────────────────────────────────────────────────── */}
      <Container>
        <Faq items={FAQ_ITEMS} title="Common questions" />
      </Container>

      {/* ── Final CTA ────────────────────────────────────────────────────── */}
      <section className="bg-ink py-16">
        <Container className="flex flex-col items-center gap-6 text-center text-white">
          <Star className="size-10 fill-butter" strokeWidth={0} />
          <h2 className="headline text-[clamp(36px,5vw,60px)] leading-tight">
            Ready to earn with your car?
          </h2>
          <p className="max-w-[460px] text-[17px] text-[#c6c9cf]">
            It takes about five minutes to list. No listing fee. Cancel or unlist any time.
          </p>
          <Button asChild size="lg" className="bg-white text-ink hover:bg-white/90 text-[17px]">
            <Link href={ctaHref}>
              List your car
              <ArrowRight className="ml-1 size-4" />
            </Link>
          </Button>
        </Container>
      </section>
    </main>
  );
}
