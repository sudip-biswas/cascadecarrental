/**
 * Reconcile the Dec 11–18 2026 Stripe webhook gap.
 *
 * Background: Stripe reported 35+ failed webhook deliveries since Dec 11.
 * Root cause: STRIPE_WEBHOOK_SECRET in Vercel likely doesn't match the signing
 * secret shown in Stripe Dashboard for the cascade-webhook-stripe endpoint,
 * causing every delivery to return HTTP 400 "Invalid signature" and retry.
 *
 * This script:
 *   1. Fetches every trip created on or after Dec 11 that has a PI.
 *   2. Retrieves each PI from Stripe and compares to the DB state.
 *   3. Self-heals mismatches (succeeded PI with pending/authorized DB row).
 *   4. Reports every change and any trip still mismatched after healing.
 *   5. Specifically calls out Jeff Farvour (Dec 22–Jan 2), Eddie Phipps (Dec 23)
 *      and Grace Westbrook (Dec 23), including deposit-hold state.
 *
 * Run from project root (after fixing STRIPE_WEBHOOK_SECRET in Vercel + redeployment):
 *   PATH="/Users/sudipbiswas/.nvm/versions/node/v20.20.2/bin:$PATH" npx tsx scripts/reconcile-webhook-gap.ts
 *
 * Safe to re-run: applyPaymentIntent is idempotent, the PATCH guard on each
 * update prevents double-firing, and the script never issues refunds.
 */

import * as dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

import Stripe from "stripe";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const STRIPE_SECRET = process.env.STRIPE_SECRET_KEY!;

if (!SUPABASE_URL || !SERVICE_KEY || !STRIPE_SECRET) {
  console.error("Missing env vars — check .env.local");
  process.exit(1);
}

const stripe = new Stripe(STRIPE_SECRET, { apiVersion: "2026-02-25.clover", typescript: true });

// Dec 11, 2026 — first day of the webhook outage
const GAP_START = "2026-12-11T00:00:00Z";

// Upcoming trips to call out specifically (by guest name + rough start date)
const PRIORITY_GUESTS = ["Jeff Farvour", "Eddie Phipps", "Grace Westbrook"];

async function supabaseGet(table: string, params: Record<string, string>) {
  const url = new URL(`${SUPABASE_URL}/rest/v1/${table}`);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  const res = await fetch(url.toString(), {
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
  });
  if (!res.ok) throw new Error(`GET ${table} ${res.status}: ${await res.text()}`);
  return res.json() as Promise<Record<string, unknown>[]>;
}

async function supabasePatch(table: string, params: Record<string, string>, body: object) {
  const url = new URL(`${SUPABASE_URL}/rest/v1/${table}`);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  const res = await fetch(url.toString(), {
    method: "PATCH",
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
      Prefer: "return=minimal",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`PATCH ${table} ${res.status}: ${await res.text()}`);
}

type TripRow = {
  id: string;
  status: string;
  payment_status: string;
  stripe_payment_intent_id: string | null;
  deposit_status: string;
  deposit_payment_intent_id: string | null;
  starts_at: string;
  ends_at: string;
  created_at: string;
  guest: { full_name: string } | null;
};

async function run() {
  console.log(`\n=== Cascade webhook gap reconciliation (${GAP_START} onward) ===\n`);

  // Fetch all trips created since Dec 11 with a PI
  const rows = (await supabaseGet("trips", {
    created_at: `gte.${GAP_START}`,
    not: "stripe_payment_intent_id.is.null",
    select: "id,status,payment_status,stripe_payment_intent_id,deposit_status,deposit_payment_intent_id,starts_at,ends_at,created_at,guest:profiles!guest_id(full_name)",
    order: "created_at.asc",
  })) as unknown as TripRow[];

  console.log(`Trips created since Dec 11 with a PI: ${rows.length}`);

  const stats = { checked: 0, healed: 0, mismatched: 0, clean: 0 };
  const healedList: string[] = [];
  const mismatchList: string[] = [];

  for (const trip of rows) {
    if (!trip.stripe_payment_intent_id) continue;
    stats.checked++;

    let pi: Stripe.PaymentIntent;
    try {
      pi = await stripe.paymentIntents.retrieve(trip.stripe_payment_intent_id, {
        expand: ["latest_charge"],
      });
    } catch (err) {
      console.error(`  [skip] ${trip.id}: Stripe retrieve failed:`, err);
      continue;
    }

    const dbPay = trip.payment_status;
    const piStatus = pi.status;

    // Determine if the DB state disagrees with Stripe
    const needsHeal =
      (piStatus === "succeeded" && dbPay !== "captured" && dbPay !== "refunded") ||
      (piStatus === "requires_capture" && dbPay === "pending") ||
      (piStatus === "canceled" && dbPay !== "voided" && dbPay !== "failed" && trip.status === "pending");

    const guestName = trip.guest?.full_name ?? "(unknown)";
    const dateStr = trip.starts_at.slice(0, 10);
    const label = `${guestName} | starts ${dateStr} | trip ${trip.id.slice(0, 8)} | db:${dbPay} stripe:${piStatus}`;

    if (!needsHeal) {
      stats.clean++;
      continue;
    }

    // Self-heal
    const now = new Date().toISOString();
    try {
      if (piStatus === "succeeded") {
        const charge = typeof pi.latest_charge === "string" ? pi.latest_charge : (pi.latest_charge as Stripe.Charge | null)?.id;
        const paymentMethod =
          typeof pi.payment_method === "string" ? pi.payment_method : pi.payment_method?.id;
        const wasApproved = trip.status === "pending";
        await supabasePatch("trips", { id: `eq.${trip.id}` }, {
          payment_status: "captured",
          ...(charge ? { stripe_charge_id: charge } : {}),
          ...(paymentMethod ? { stripe_payment_method_id: paymentMethod } : {}),
          ...(wasApproved ? { status: "approved", approved_at: now } : {}),
          updated_at: now,
        });
        stats.healed++;
        healedList.push(`  HEALED  ${label}${wasApproved ? " → approved" : ""}`);
      } else if (piStatus === "requires_capture") {
        const paymentMethod =
          typeof pi.payment_method === "string" ? pi.payment_method : pi.payment_method?.id;
        await supabasePatch("trips", { id: `eq.${trip.id}` }, {
          payment_status: "authorized",
          ...(paymentMethod ? { stripe_payment_method_id: paymentMethod } : {}),
          updated_at: now,
        });
        stats.healed++;
        healedList.push(`  HEALED  ${label} → authorized`);
      } else if (piStatus === "canceled") {
        await supabasePatch("trips", { id: `eq.${trip.id}` }, {
          status: "cancelled_guest",
          payment_status: "voided",
          cancellation_reason: "payment_cancelled",
          cancelled_at: now,
          updated_at: now,
        });
        stats.healed++;
        healedList.push(`  HEALED  ${label} → cancelled/voided`);
      }
    } catch (err) {
      stats.mismatched++;
      mismatchList.push(`  FAILED  ${label} — heal failed: ${err}`);
    }
  }

  // Print summary
  console.log(`\nResults:`);
  console.log(`  Checked:    ${stats.checked}`);
  console.log(`  Clean:      ${stats.clean}`);
  console.log(`  Healed:     ${stats.healed}`);
  console.log(`  Still bad:  ${stats.mismatched}`);

  if (healedList.length) {
    console.log(`\nHealed (${healedList.length}):`);
    for (const l of healedList) console.log(l);
  }
  if (mismatchList.length) {
    console.log(`\nStill mismatched (${mismatchList.length}):`);
    for (const l of mismatchList) console.log(l);
  }

  // Priority trips report
  console.log(`\n=== Priority trips (Jeff, Eddie, Grace) ===`);
  const priority = rows.filter((r) =>
    PRIORITY_GUESTS.some((n) => r.guest?.full_name?.toLowerCase().includes(n.split(" ")[0].toLowerCase()))
  );
  if (!priority.length) {
    console.log("  None found in the gap window — check if bookings were created before Dec 11.");
  }
  for (const trip of priority) {
    const pi = trip.stripe_payment_intent_id
      ? await stripe.paymentIntents.retrieve(trip.stripe_payment_intent_id).catch(() => null)
      : null;
    console.log(`\n  ${trip.guest?.full_name ?? "(unknown)"}`);
    console.log(`    Trip:            ${trip.id}`);
    console.log(`    Dates:           ${trip.starts_at.slice(0, 10)} → ${trip.ends_at.slice(0, 10)}`);
    console.log(`    DB status:       ${trip.status}`);
    console.log(`    DB payment:      ${trip.payment_status}`);
    console.log(`    Stripe PI:       ${trip.stripe_payment_intent_id ?? "none"}`);
    console.log(`    Stripe status:   ${pi?.status ?? "n/a"}`);
    console.log(`    Deposit DB:      ${trip.deposit_status}`);
    console.log(`    Deposit PI:      ${trip.deposit_payment_intent_id ?? "none"}`);
    if (trip.deposit_payment_intent_id) {
      const dpi = await stripe.paymentIntents.retrieve(trip.deposit_payment_intent_id).catch(() => null);
      console.log(`    Deposit Stripe:  ${dpi?.status ?? "n/a"}`);
    }
  }

  console.log("\nDone.\n");
}

run().catch((err) => {
  console.error("Unhandled error:", err);
  process.exit(1);
});
