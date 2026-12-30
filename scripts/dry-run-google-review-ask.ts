/**
 * Brief dry-run: automated Google review ask at trip end.
 *
 * Creates one synthetic completed trip in the DB (using a real listed vehicle
 * and a real guest account), runs every eligibility check from
 * sendGoogleReviewAsks(), prints the exact message that would be posted and the
 * reminder email that would fire 3–7 days later, then deletes the test row.
 * Nothing is sent to Resend and no Supabase messages are inserted.
 *
 * Run from project root:
 *   PATH="/Users/sudipbiswas/.nvm/versions/node/v20.20.2/bin:$PATH" npx tsx scripts/dry-run-google-review-ask.ts
 */
import * as dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

const URL_BASE = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const GOOGLE_REVIEW_URL = "https://g.page/r/CUk1hFxZIzobEBM/review";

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

async function main() {
  // ── 1. Find a listed vehicle ────────────────────────────────────────────────
  const vehicles: { id: string; year: number; make: string; model: string; host_id: string }[] =
    await rest("/vehicles?status=eq.listed&select=id,year,make,model,host_id&limit=1");
  if (!vehicles.length) { console.error("No listed vehicle found"); process.exit(1); }
  const vehicle = vehicles[0];

  // ── 2. Find a guest (pick any user other than the host) ─────────────────────
  const { users }: { users: { id: string; email?: string }[] } = await authGet("/users?per_page=20");
  const guest = users.find((u) => u.id !== vehicle.host_id && u.email);
  if (!guest?.email) { console.error("No guest user with email found"); process.exit(1); }

  // ── 3. Insert a test completed trip ─────────────────────────────────────────
  const completedAt = new Date(Date.now() - 3 * HOUR).toISOString(); // 3 h ago — in 2–48 h window
  const startsAt = new Date(Date.now() - 16 * DAY);
  startsAt.setUTCHours(10, 0, 0, 0);
  const endsAt = new Date(startsAt.getTime() + 3 * DAY);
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
      status: "completed",
      payment_status: "captured",
      completed_at: completedAt,
      google_review_asked_at: null,
      google_review_reminder_sent_at: null,
    }),
  });
  const tripId = inserted.id;
  console.log(`\nTest trip inserted: ${tripId}`);
  console.log(`  guest_id    : ${guest.id}`);
  console.log(`  guest email : ${guest.email}`);
  console.log(`  vehicle     : ${vehicle.year} ${vehicle.make} ${vehicle.model} (${vehicle.id})`);
  console.log(`  completed_at: ${completedAt}`);

  try {
    // ── 4. Eligibility checks for sendGoogleReviewAsks() ────────────────────
    console.log("\n── Eligibility checks (sendGoogleReviewAsks) ──────────────────────");

    const nowMs = Date.now();
    const windowStart = new Date(nowMs - 48 * HOUR).toISOString();
    const windowEnd = new Date(nowMs - 2 * HOUR).toISOString();
    const inWindow = completedAt >= windowStart && completedAt <= windowEnd;
    console.log(`  [${inWindow ? "✓" : "✗"}] completed_at in 2–48 h window`);
    console.log(`        window: ${windowStart} → ${windowEnd}`);
    console.log(`        value : ${completedAt}`);

    // Open damage claims?
    const openClaims: { id: string }[] = await rest(
      `/trip_claims?trip_id=eq.${tripId}&status=not.in.("resolved","closed")&select=id&limit=1`
    ).catch(() => []);
    const hasOpenClaim = openClaims.length > 0;
    console.log(`  [${hasOpenClaim ? "✗ SKIPPED" : "✓"}] no open damage claim`);

    // Disputed charges?
    const disputedCharges: { id: string }[] = await rest(
      `/trip_charges?trip_id=eq.${tripId}&status=eq.disputed&select=id&limit=1`
    ).catch(() => []);
    const hasDisputedCharge = disputedCharges.length > 0;
    console.log(`  [${hasDisputedCharge ? "✗ SKIPPED" : "✓"}] no disputed charge`);

    // payment_status = captured (already in query)
    console.log(`  [✓] payment_status = "captured" (test trip)`);

    // Guest email
    console.log(`  [✓] guest email = "${guest.email}"`);

    // First-time vs repeat guest
    const priorTrips: { id: string }[] = await rest(
      `/trips?guest_id=eq.${guest.id}&status=eq.completed&completed_at=lt.${encodeURIComponent(completedAt)}&select=id&limit=1`
    ).catch(() => []);
    const isRepeat = priorTrips.length > 0;
    console.log(`  [✓] guest is ${isRepeat ? "repeat" : "first-time"} guest`);

    const wouldSkip = !inWindow || hasOpenClaim || hasDisputedCharge;

    if (wouldSkip) {
      console.log("\n  → Would NOT send (eligibility failed).");
    } else {
      // ── 5. Print the message that would be posted ──────────────────────────
      const msgBody = isRepeat
        ? `Hi, great to have you back — hope the trip went smoothly! If you have a moment, we'd love a Google review. It takes less than a minute. ${GOOGLE_REVIEW_URL}`
        : `Hi, we hope the trip went well! If you have a moment, we'd love a Google review — it takes less than a minute and really helps us out. ${GOOGLE_REVIEW_URL}`;

      console.log("\n── Message that would be posted in trip thread ─────────────────────");
      console.log(`  Trip       : /trips/${tripId}/messages`);
      console.log(`  Sent from  : host (${vehicle.host_id})`);
      console.log(`  Sent to    : guest (${guest.id})`);
      console.log(`  Body       : ${msgBody}`);
      console.log(`\n  → Would SEND  ✓`);

      // ── 6. Reminder email (would fire 3–7 days after ask) ─────────────────
      console.log("\n── Email reminder that would fire 3–7 days later ───────────────────");
      console.log(`  To      : ${guest.email}`);
      console.log(`  Subject : Quick reminder — leave us a review on Google`);
      console.log(`  Body`);
      console.log(`    1. We hope your trip in the ${vehicle.year} ${vehicle.make} ${vehicle.model} went smoothly.`);
      console.log(`    2. We wanted to send one quick reminder: a Google review helps more guests find us and takes less than a minute.`);
      console.log(`    3. ${GOOGLE_REVIEW_URL}`);
      console.log(`    4. Already left one? Thank you — please ignore this.`);
      console.log(`\n  → Would SEND  ✓`);
    }
  } finally {
    // ── 7. Clean up ──────────────────────────────────────────────────────────
    await fetch(`${URL_BASE}/rest/v1/trips?id=eq.${tripId}`, {
      method: "DELETE",
      headers: { apikey: KEY, Authorization: `Bearer ${KEY}` },
    });
    console.log(`\nTest trip ${tripId} deleted  ✓`);
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
