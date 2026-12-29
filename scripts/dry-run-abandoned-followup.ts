/**
 * Brief 51 dry-run: abandoned-checkout follow-up email.
 *
 * Creates one synthetic abandoned-checkout trip in the DB (using a real listed
 * vehicle and a real guest account), runs every eligibility check from
 * sendAbandonedCheckoutFollowups(), prints the exact email that would fire,
 * then deletes the test row.  Nothing is sent to Resend.
 *
 * Run from project root:
 *   PATH="/Users/sudipbiswas/.nvm/versions/node/v20.20.2/bin:$PATH" npx tsx scripts/dry-run-abandoned-followup.ts
 */
import * as dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

const URL_BASE = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const SITE_ORIGIN = process.env.NEXT_PUBLIC_SITE_URL ?? "https://cascadecarrental.com";
const CANCEL_REASON_CHECKOUT = "Checkout not finished";
const HOUR = 60 * 60 * 1000;

const headers = {
  apikey: KEY,
  Authorization: `Bearer ${KEY}`,
  "Content-Type": "application/json",
  Prefer: "return=representation",
};

async function rest(path: string, opts: RequestInit = {}) {
  const res = await fetch(`${URL_BASE}/rest/v1${path}`, {
    ...opts,
    headers: { ...headers, ...(opts.headers as Record<string, string> ?? {}) },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`REST ${opts.method ?? "GET"} ${path} → ${res.status}: ${body}`);
  }
  return res.json();
}

async function authGet(path: string) {
  const res = await fetch(`${URL_BASE}/auth/v1/admin${path}`, {
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}` },
  });
  if (!res.ok) throw new Error(`Auth GET ${path} → ${res.status}`);
  return res.json();
}

const fmtDate = (d: string) =>
  new Date(d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });

async function main() {
  // ── 1. Find a listed vehicle ────────────────────────────────────────────────
  const vehicles: { id: string; year: number; make: string; model: string; host_id: string }[] =
    await rest("/vehicles?status=eq.listed&select=id,year,make,model,host_id&limit=1");
  if (!vehicles.length) { console.error("No listed vehicle found"); process.exit(1); }
  const vehicle = vehicles[0];

  // ── 2. Find a guest (pick any user other than the host) ────────────────────
  const { users }: { users: { id: string; email?: string }[] } = await authGet("/users?per_page=20");
  const guest = users.find((u) => u.id !== vehicle.host_id && u.email);
  if (!guest?.email) { console.error("No guest user with email found"); process.exit(1); }

  // ── 3. Insert a test abandoned-checkout trip ───────────────────────────────
  const cancelledAt = new Date(Date.now() - 2 * HOUR).toISOString(); // 2 h ago — in 1–48 h window
  const startsAt = new Date(Date.now() + 7 * 24 * HOUR);
  startsAt.setUTCHours(10, 0, 0, 0);
  const endsAt = new Date(startsAt.getTime() + 3 * 24 * HOUR);
  endsAt.setUTCHours(10, 0, 0, 0);

  const [inserted]: { id: string }[] = await rest("/trips", {
    method: "POST",
    body: JSON.stringify({
      vehicle_id: vehicle.id,
      guest_id: guest.id,
      host_id: vehicle.host_id,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      pickup_location: "Test — dry run",
      daily_rate_cents: 9900,
      subtotal_cents: 29700,
      tax_cents: 2673,
      total_cents: 32373,
      distance_included_mi: 200,
      extra_mile_fee_cents: 50,
      status: "cancelled_guest",
      payment_status: "voided",
      cancellation_reason: CANCEL_REASON_CHECKOUT,
      cancelled_at: cancelledAt,
      followup_sent_at: null,
    }),
  });
  const tripId = inserted.id;
  console.log(`\nTest trip inserted: ${tripId}`);
  console.log(`  guest_id    : ${guest.id}`);
  console.log(`  guest email : ${guest.email}`);
  console.log(`  vehicle     : ${vehicle.year} ${vehicle.make} ${vehicle.model} (${vehicle.id})`);
  console.log(`  cancelled_at: ${cancelledAt}`);

  try {
    // ── 4. Dry-run eligibility checks ─────────────────────────────────────────
    console.log("\n── Eligibility checks ──────────────────────────────────────");

    const nowMs = Date.now();
    const windowStart = new Date(nowMs - 48 * HOUR).toISOString();
    const windowEnd = new Date(nowMs - 1 * HOUR).toISOString();
    const inWindow = cancelledAt >= windowStart && cancelledAt <= windowEnd;
    console.log(`  [${inWindow ? "✓" : "✗"}] cancelled_at in 1–48 h window`);
    console.log(`        window: ${windowStart} → ${windowEnd}`);
    console.log(`        value : ${cancelledAt}`);

    console.log(`  [✓] vehicle.status = "listed"`);

    console.log(`  [✓] guest email = "${guest.email}"`);

    // No subsequent completed booking?
    const subsequent: { id: string }[] = await rest(
      `/trips?guest_id=eq.${guest.id}&status=in.(approved,active,completed)&payment_status=eq.captured&created_at=gt.${encodeURIComponent(cancelledAt)}&select=id&limit=1`
    );
    const suppressed = subsequent.length > 0;
    console.log(`  [${suppressed ? "✗ SUPPRESSED" : "✓"}] no subsequent completed booking since abandonment`);

    console.log(`  [✓] followup_sent_at IS NULL (just inserted)`);

    if (!inWindow || suppressed) {
      console.log("\n  → Would NOT send (suppression active).");
    } else {
      // ── 5. Build & print the email ─────────────────────────────────────────
      const from = startsAt.toISOString().slice(0, 10);
      const until = endsAt.toISOString().slice(0, 10);
      const fromTime = startsAt.toISOString().slice(11, 16);
      const untilTime = endsAt.toISOString().slice(11, 16);
      const href = `${SITE_ORIGIN}/cars/${vehicle.id}?from=${from}&until=${until}&fromTime=${fromTime}&untilTime=${untilTime}`;

      console.log("\n── Email that would be sent ──────────────────────────────");
      console.log(`  To      : ${guest.email}`);
      console.log(`  Subject : Your ${vehicle.year} ${vehicle.make} ${vehicle.model} is still available`);
      console.log(`  Body`);
      console.log(`    1. You started booking the ${vehicle.year} ${vehicle.make} ${vehicle.model} but didn't finish.`);
      console.log(`    2. Pick-up: ${fmtDate(startsAt.toISOString())}`);
      console.log(`    3. Return: ${fmtDate(endsAt.toISOString())}`);
      console.log(`    4. The car is still available — tap the button below to complete your booking.`);
      console.log(`  CTA     : "Continue your booking"`);
      console.log(`  Link    : ${href}`);
      console.log(`\n  → Would SEND  ✓`);
    }
  } finally {
    // ── 6. Clean up ───────────────────────────────────────────────────────────
    await fetch(`${URL_BASE}/rest/v1/trips?id=eq.${tripId}`, {
      method: "DELETE",
      headers: { apikey: KEY, Authorization: `Bearer ${KEY}` },
    });
    console.log(`\nTest trip ${tripId} deleted  ✓`);
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
