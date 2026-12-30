import type Stripe from "stripe";
import { after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Database, Trip } from "@/lib/supabase/types";
import { stripe } from "@/lib/stripe/server";
import { CANCEL_REASON } from "@/lib/trip-status";
import { hostEarningsCents, type DailyPrices } from "@/lib/pricing";
import { notify, notifyTrip, notifyTripLater, type TripEvent } from "@/lib/notify";
import { holdDeposit } from "@/lib/charges";
import { isPayOverTime } from "@/lib/pay-over-time";
import { withBuffer } from "@/lib/trip-rules";
import { sendDueScheduledMessages, sendAirportPickupOptionsLater, syncTripMessagesLater, tripConversation } from "@/lib/scheduled-messages";
import { askForLicenceReviewLater } from "@/lib/guest-checks";
import { allRows } from "@/lib/supabase/all-rows";
import { pluralize } from "@/lib/utils";
import { HOST_REVIEW_DAYS, hostReviewDaysLeft, hostReviewReminder } from "@/components/trip-panels/review/window";
import { sendEmail } from "@/lib/email";

const SITE_ORIGIN = process.env.NEXT_PUBLIC_SITE_URL ?? "https://cascadecarrental.com";

type TripUpdate = Database["public"]["Tables"]["trips"]["Update"];

/** An unpaid checkout holds the car for this long before others can book it. */
const CHECKOUT_HOLD_MS = 30 * 60 * 1000;

const ACTIVE_STATUSES = '("cancelled_guest","cancelled_host")';

export function isCancelled(status: Trip["status"]) {
  return status === "cancelled_guest" || status === "cancelled_host";
}

/**
 * Trips that still hold their dates: anything not cancelled, except unpaid
 * checkouts older than the hold. Use with `.or()` next to a not-cancelled filter.
 */
export function holdsDates(now = Date.now()) {
  const cutoff = new Date(now - CHECKOUT_HOLD_MS).toISOString();
  return `status.neq.pending,payment_status.not.in.(pending,failed),created_at.gte.${cutoff}`;
}

/**
 * Voids a payment the guest shouldn't pay (the card hold is released).
 * Per policy: if the PI has already captured money, we do NOT refund it
 * automatically — that requires Sudip to act manually in Stripe Dashboard.
 * Returns "captured" in that case so the caller can store it on the trip row.
 */
async function releasePayment(paymentIntentId: string | null): Promise<"voided" | "refunded" | "captured"> {
  if (!paymentIntentId) return "voided";
  try {
    await stripe.paymentIntents.cancel(paymentIntentId);
    return "voided";
  } catch (err) {
    if ((err as Stripe.errors.StripeError).code !== "payment_intent_unexpected_state") throw err;
  }
  const pi = await stripe.paymentIntents.retrieve(paymentIntentId);
  if (pi.status !== "succeeded") return "voided";
  // Policy: never issue automated refunds. The PI captured money — flag it for
  // manual action instead of calling stripe.refunds.create.
  console.error("[ALERT] releasePayment: PI already captured — manual refund required in Stripe Dashboard:", paymentIntentId);
  return "captured";
}

async function updateTrip(id: string, update: TripUpdate) {
  const admin = createAdminClient();
  const { error } = await admin
    .from("trips")
    .update({ ...update, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw error;
}

/**
 * Frees dates held by checkouts nobody finished: anything unpaid for over 30
 * minutes, plus this guest's own earlier attempts on the same car.
 */
export async function releaseStaleCheckouts(vehicleId: string, guestId: string) {
  const admin = createAdminClient();
  const cutoff = new Date(Date.now() - CHECKOUT_HOLD_MS).toISOString();
  const { data: stale } = await admin
    .from("trips")
    .select("id, stripe_payment_intent_id, payment_status")
    .eq("vehicle_id", vehicleId)
    .eq("status", "pending")
    .in("payment_status", ["pending", "failed"])
    .or(`created_at.lt.${cutoff},guest_id.eq.${guestId}`);

  for (const trip of stale ?? []) {
    // Check Stripe truth before releasing: the row's payment_status may be stale
    // (missed webhook). A succeeded PI means the checkout did complete — self-heal
    // rather than voiding money the guest already paid.
    if (trip.stripe_payment_intent_id) {
      try {
        const pi = await stripe.paymentIntents.retrieve(trip.stripe_payment_intent_id);
        if (pi.status === "succeeded") {
          await applyPaymentIntent(pi);
          continue; // self-healed; do not void
        }
      } catch {
        // If we can't reach Stripe, fall through to release conservatively.
      }
    }
    const released = await releasePayment(trip.stripe_payment_intent_id);
    await updateTrip(trip.id, {
      status: "cancelled_guest",
      payment_status: released === "voided" && trip.payment_status === "failed" ? "failed" : released,
      cancellation_reason: CANCEL_REASON.checkoutNotFinished,
      cancelled_at: new Date().toISOString(),
    });
  }
}

/**
 * True when the car is booked or blocked for any part of [start, end). Other
 * trips count as `bufferHours` longer on both ends, so the host has time to
 * turn the car around.
 */
export async function hasConflict(vehicleId: string, start: Date, end: Date, bufferHours = 0) {
  const admin = createAdminClient();
  const bufferMs = bufferHours * 60 * 60 * 1000;
  const [trips, blocks] = await Promise.all([
    admin
      .from("trips")
      .select("id")
      .eq("vehicle_id", vehicleId)
      .not("status", "in", ACTIVE_STATUSES)
      .or(holdsDates())
      .lt("starts_at", new Date(end.getTime() + bufferMs).toISOString())
      .gt("ends_at", new Date(start.getTime() - bufferMs).toISOString())
      .limit(1),
    admin
      .from("vehicle_availability")
      .select("id")
      .eq("vehicle_id", vehicleId)
      .lt("blocked_from", end.toISOString())
      .gt("blocked_to", start.toISOString())
      .limit(1),
  ]);
  if (trips.error) throw trips.error;
  if (blocks.error) throw blocks.error;
  return trips.data.length > 0 || blocks.data.length > 0;
}

/** Booked and blocked ranges for a car, for date pickers. Trips include the car's buffer. */
export async function unavailableRanges(vehicleId: string) {
  const admin = createAdminClient();
  const [{ data: car }, { data: trips }, { data: blocks }] = await Promise.all([
    admin.from("vehicles").select("trip_buffer_hours").eq("id", vehicleId).maybeSingle(),
    admin
      .from("trips")
      .select("starts_at, ends_at")
      .eq("vehicle_id", vehicleId)
      .not("status", "in", ACTIVE_STATUSES)
      .or(holdsDates())
      .gt("ends_at", new Date().toISOString()),
    admin
      .from("vehicle_availability")
      .select("blocked_from, blocked_to")
      .eq("vehicle_id", vehicleId)
      .gt("blocked_to", new Date().toISOString()),
  ]);
  return [
    ...(trips ?? []).map((t) => withBuffer({ from: t.starts_at, to: t.ends_at }, car?.trip_buffer_hours ?? 0)),
    ...(blocks ?? []).map((b) => ({ from: b.blocked_from, to: b.blocked_to })),
  ];
}

/**
 * Brings a trip in line with its PaymentIntent. Safe to call more than once,
 * so both the webhook and the checkout page use it.
 */
export async function applyPaymentIntent(pi: Stripe.PaymentIntent) {
  const admin = createAdminClient();
  const { data: trip } = await admin
    .from("trips")
    .select("id, status, payment_status, paid_with, starts_at, deposit_cents, deposit_status")
    .eq("stripe_payment_intent_id", pi.id)
    .maybeSingle();
  if (!trip) return null;

  const now = new Date().toISOString();
  const cancelled = isCancelled(trip.status);
  // The saved card, so charges after the trip can use it. A trip paid over
  // time already has its own card on file, and the lender can't be charged again.
  const paymentMethod = isPayOverTime(trip.paid_with)
    ? undefined
    : typeof pi.payment_method === "string"
      ? pi.payment_method
      : pi.payment_method?.id;
  let update: TripUpdate | null = null;
  let event: TripEvent | null = null;

  switch (pi.status) {
    case "succeeded": {
      if (trip.payment_status === "captured" || trip.payment_status === "refunded") break;
      if (cancelled) {
        // Paid after the trip was called off. Per policy: no automated refunds.
        // Record the captured money and alert — Sudip processes the refund manually
        // in Stripe Dashboard. The trip stays cancelled in status.
        const charge = typeof pi.latest_charge === "string" ? pi.latest_charge : pi.latest_charge?.id;
        console.error("[ALERT] Payment arrived after cancellation — manual refund required in Stripe Dashboard. PI:", pi.id, "trip:", trip.id);
        update = { payment_status: "captured", stripe_charge_id: charge ?? null };
        break;
      }
      const charge = typeof pi.latest_charge === "string" ? pi.latest_charge : pi.latest_charge?.id;
      update = {
        payment_status: "captured",
        stripe_charge_id: charge ?? null,
        ...(paymentMethod ? { stripe_payment_method_id: paymentMethod } : {}),
        ...(trip.status === "pending" ? { status: "approved" as const, approved_at: now } : {}),
      };
      // A held card being charged means the host accepted; otherwise it was instant book.
      if (trip.status === "pending") event = trip.payment_status === "authorized" ? "accepted" : "booked";
      break;
    }
    case "requires_capture": {
      if (cancelled) {
        update = { payment_status: await releasePayment(pi.id) };
      } else if (trip.payment_status === "pending" || trip.payment_status === "failed") {
        update = {
          payment_status: "authorized",
          ...(paymentMethod ? { stripe_payment_method_id: paymentMethod } : {}),
        };
        event = "requested";
      }
      break;
    }
    case "canceled": {
      if (trip.status === "pending") {
        const expired = pi.cancellation_reason === "automatic";
        update = {
          status: expired ? "cancelled_host" : "cancelled_guest",
          payment_status: "voided",
          cancellation_reason: expired ? CANCEL_REASON.hostMissed : CANCEL_REASON.paymentCancelled,
          cancelled_at: now,
        };
        if (expired && trip.payment_status === "authorized") event = "expired";
      } else if (trip.payment_status === "pending" || trip.payment_status === "authorized") {
        update = { payment_status: "voided" };
      }
      break;
    }
    case "requires_payment_method": {
      if (pi.last_payment_error && trip.status === "pending" && trip.payment_status === "pending") {
        update = {
          status: "cancelled_guest",
          payment_status: "failed",
          cancellation_reason: CANCEL_REASON.paymentFailed,
          cancelled_at: now,
        };
      }
      break;
    }
  }

  if (update) await updateTrip(trip.id, update);
  // Both the webhook and the page can get here for one change; the notice is sent once.
  if (event) notifyTripLater(trip.id, event);
  if (event === "booked" || event === "accepted") {
    syncTripMessagesLater(trip.id, { sendDue: true });
    askForLicenceReviewLater(trip.id);
    sendAirportPickupOptionsLater(trip.id);
    // Same-day bookings: attempt the deposit hold immediately so it doesn't
    // wait for the next settle pass. Fire-and-forget; holdDeposit never throws.
    const msUntilStart = new Date(trip.starts_at).getTime() - Date.now();
    if (trip.deposit_cents > 0 && trip.deposit_status === "none" && msUntilStart < 24 * 60 * 60 * 1000 && msUntilStart > 0) {
      after(() => holdDeposit(trip.id));
    }
  }
  return { ...trip, ...update };
}

type MoneyTrip = Pick<Trip, "id" | "payment_status" | "stripe_payment_intent_id">;

/**
 * Releases a card hold, or refunds up to `refundCents` of a captured payment.
 * Returns the payment status to store.
 */
export async function settleCancellation(
  trip: MoneyTrip,
  refundCents: number
): Promise<Trip["payment_status"]> {
  if (trip.payment_status === "pending" || trip.payment_status === "authorized") {
    return releasePayment(trip.stripe_payment_intent_id);
  }
  if (trip.payment_status === "captured" && refundCents > 0) {
    // Policy: no automated refunds. Notify the host that manual action is needed.
    console.error("[ALERT] Refund due on cancellation — manual action required:", trip.id, "amount:", refundCents);
    notifyTripLater(trip.id, "refund_due", { amountCents: refundCents });
    return "captured"; // money is still present; Sudip refunds via Stripe Dashboard
  }
  return trip.payment_status;
}

interface PayoutTrip {
  id: string;
  host_id: string;
  subtotal_cents: number;
  stripe_charge_id: string | null;
}

/**
 * Transfers the host's share of a completed trip to their Stripe Connect
 * account and marks it paid out. Idempotent — Stripe deduplicates on the
 * idempotency key. False when the host has no bank to pay yet.
 */
async function payoutHost(trip: PayoutTrip): Promise<boolean> {
  const admin = createAdminClient();
  const { data: profile } = await admin
    .from("profiles")
    .select("stripe_account_id")
    .eq("id", trip.host_id)
    .single();

  if (!profile?.stripe_account_id) return false; // host hasn't connected their bank yet

  const amount = hostEarningsCents(trip.subtotal_cents);
  if (amount > 0) {
    await stripe.transfers.create(
      {
        amount,
        currency: "usd",
        destination: profile.stripe_account_id,
        transfer_group: trip.id,
        ...(trip.stripe_charge_id ? { source_transaction: trip.stripe_charge_id } : {}),
      },
      { idempotencyKey: `payout-${trip.id}` }
    );
  }
  await updateTrip(trip.id, { paid_out_at: new Date().toISOString() });
  return true;
}

export interface SettleResult {
  completed: number;
  started: number;
  expired: number;
  paidOut: number;
  /** Trips whose missed-webhook was caught by the reconciliation pass and self-healed. */
  healed?: number;
  /** Deposit holds placed on approved trips starting within 24 hours. */
  depositsSoon?: number;
  /** Failed deposit holds retried (up to 3 total attempts). */
  depositsRetried?: number;
  /** Abandoned-checkout follow-up emails sent this pass. */
  followups?: number;
  /** Google review asks (in-thread messages) sent this pass. */
  reviewAsks?: number;
  /** Google review email reminders sent this pass. */
  reviewReminders?: number;
}

const PAYOUT_SELECT = "id, host_id, subtotal_cents, stripe_charge_id";

/**
 * Moves trips along as time passes: paid trips start and finish, requests
 * nobody answered before pick-up are dropped, and so are checkouts that never
 * got paid. `scope` is an `.or()` filter that limits it to someone's trips.
 * Each update only returns the rows it changed, so two runs at once can't
 * both act on a trip.
 */
async function settle(scope: string | null): Promise<SettleResult> {
  const admin = createAdminClient();
  const now = new Date().toISOString();
  const scoped = <Q extends { or: (filter: string) => Q }>(query: Q) => (scope ? query.or(scope) : query);
  const result: SettleResult = { completed: 0, started: 0, expired: 0, paidOut: 0 };

  const { data: completed } = await scoped(
    admin
      .from("trips")
      .update({ status: "completed", completed_at: now, updated_at: now })
      .in("status", ["approved", "active"])
      .eq("payment_status", "captured")
      .lte("ends_at", now)
  ).select("id");
  for (const trip of completed ?? []) notifyTripLater(trip.id, "completed");
  result.completed = completed?.length ?? 0;

  // Pay hosts for finished trips, including ones an earlier run couldn't pay
  // (no bank connected yet, or Stripe was down). Trips completed before
  // completed_at existed were paid by the old code, so they're left alone.
  const { data: unpaid } = await scoped(
    admin
      .from("trips")
      .select(PAYOUT_SELECT)
      .eq("status", "completed")
      .eq("payment_status", "captured")
      .not("completed_at", "is", null)
      .is("paid_out_at", null)
  );
  const payouts = await Promise.allSettled((unpaid ?? []).map(payoutHost));
  for (const p of payouts) if (p.status === "rejected") console.error("[payout]", p.reason);
  result.paidOut = payouts.filter((p) => p.status === "fulfilled" && p.value).length;

  const { data: started } = await scoped(
    admin
      .from("trips")
      .update({ status: "active", updated_at: now })
      .eq("status", "approved")
      .eq("payment_status", "captured")
      .lte("starts_at", now)
  ).select("id");
  // holdDeposit never throws, so one card can't stop the rest.
  await Promise.all((started ?? []).map((t) => holdDeposit(t.id)));
  result.started = started?.length ?? 0;

  // Deposit "starting soon": place holds for approved trips starting within the next 24 hours
  // that haven't been held yet. This runs the hold the day before pick-up so it's in place
  // before guests arrive, rather than waiting until starts_at exactly.
  const startingSoonCutoff = new Date(Date.now() + 24 * HOUR).toISOString();
  const { data: depositSoon } = await scoped(
    admin
      .from("trips")
      .select("id")
      .eq("status", "approved")
      .eq("payment_status", "captured")
      .eq("deposit_status", "none")
      .gt("deposit_cents", 0)
      .gt("starts_at", now)
      .lte("starts_at", startingSoonCutoff)
  );
  await Promise.all((depositSoon ?? []).map((t) => holdDeposit(t.id)));
  result.depositsSoon = depositSoon?.length ?? 0;

  // Deposit retry: re-attempt for approved/active trips whose hold failed with fewer than
  // 3 attempts so far. holdDeposit's guard handles the attempt cap.
  const { data: depositRetry } = await scoped(
    admin
      .from("trips")
      .select("id")
      .in("status", ["approved", "active"])
      .eq("payment_status", "captured")
      .eq("deposit_status", "failed")
      .lt("deposit_hold_attempts", 3)
      .gt("deposit_cents", 0)
  );
  await Promise.all((depositRetry ?? []).map((t) => holdDeposit(t.id)));
  result.depositsRetried = depositRetry?.length ?? 0;

  // Reconcile: for every pending or authorized trip with a PI, check Stripe truth.
  // Catches two missed-webhook scenarios before the lapse check runs:
  //   1. payment_status=pending: instant-book PI succeeded (Larissa incident Nov 26 2026)
  //   2. payment_status=authorized: host accepted and capture succeeded, but
  //      payment_intent.succeeded webhook never landed (Dec 11-18 2026 outage)
  // In both cases a succeeded PI heals the trip to captured/approved with no refund.
  const RECONCILE_WINDOW = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data: pendingPIs } = await scoped(
    admin
      .from("trips")
      .select("id, stripe_payment_intent_id")
      .eq("status", "pending")
      .in("payment_status", ["pending", "authorized"])
      .not("stripe_payment_intent_id", "is", null)
      .gte("starts_at", RECONCILE_WINDOW)
  );
  for (const t of pendingPIs ?? []) {
    if (!t.stripe_payment_intent_id) continue;
    try {
      const pi = await stripe.paymentIntents.retrieve(t.stripe_payment_intent_id);
      if (pi.status === "succeeded") {
        await applyPaymentIntent(pi);
        result.healed = (result.healed ?? 0) + 1;
      }
    } catch (err) {
      console.error("[settle] reconcile failed for trip", t.id, err);
    }
  }

  // Only auto-close host-missed requests (payment_status = "authorized"): the guest's
  // card has an active hold that must be released. Abandoned checkouts (payment_status ≠
  // "authorized") are left as-is — there is nothing financial to release and auto-cancelling
  // them risks voiding a real payment that was slow to capture (as happened Nov 26).
  const { data: lapsed } = await scoped(
    admin
      .from("trips")
      .select("id, stripe_payment_intent_id")
      .eq("status", "pending")
      .eq("payment_status", "authorized")
      .lte("starts_at", now)
  );

  for (const trip of lapsed ?? []) {
    try {
      const released = await releasePayment(trip.stripe_payment_intent_id);
      await updateTrip(trip.id, {
        status: "cancelled_host",
        payment_status: released,
        cancellation_reason: CANCEL_REASON.hostMissed,
        cancelled_at: now,
      });
    } catch (err) {
      // Left pending, so the next run tries again.
      console.error("[settle] couldn't close", trip.id, err);
      continue;
    }
    notifyTripLater(trip.id, "expired");
    result.expired++;
  }

  result.followups = await sendAbandonedCheckoutFollowups(admin, scope);
  result.reviewAsks = await sendGoogleReviewAsks(admin, scope);
  result.reviewReminders = await sendGoogleReviewReminders(admin, scope);

  return result;
}

/**
 * Sends a one-time re-engagement email to guests who abandoned a checkout
 * between 1 and 4 hours ago. Called from settle() so it piggybacks on both
 * the daily cron (scope = null, all trips) and page-load sweeps (scoped to
 * one user's trips). Stamps followup_sent_at before firing the email so
 * concurrent runs never double-send.
 *
 * Returns the number of emails dispatched this pass.
 */
async function sendAbandonedCheckoutFollowups(
  admin: ReturnType<typeof createAdminClient>,
  scope: string | null
): Promise<number> {
  const nowMs = Date.now();
  const windowStart = new Date(nowMs - 48 * HOUR).toISOString(); // at most 48 h ago
  const windowEnd = new Date(nowMs - 1 * HOUR).toISOString();    // at least 1 h ago

  const baseQuery = admin
    .from("trips")
    .select("id, guest_id, vehicle_id, starts_at, ends_at, cancelled_at")
    .eq("status", "cancelled_guest")
    .eq("cancellation_reason", CANCEL_REASON.checkoutNotFinished)
    .is("followup_sent_at", null)
    .gte("cancelled_at", windowStart)
    .lte("cancelled_at", windowEnd);

  const { data: abandoned } = await (scope ? baseQuery.or(scope) : baseQuery);
  if (!abandoned?.length) return 0;

  const fmtDate = (d: string) =>
    new Date(d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });

  let sent = 0;
  for (const trip of abandoned) {
    // Eligibility 1: vehicle must still be listed.
    const { data: vehicle } = await admin
      .from("vehicles")
      .select("id, year, make, model, status")
      .eq("id", trip.vehicle_id)
      .maybeSingle();
    if (vehicle?.status !== "listed") continue;

    // Eligibility 2: guest must have an email address.
    const { data: authUser } = await admin.auth.admin.getUserById(trip.guest_id);
    const email = authUser?.user?.email;
    if (!email) continue;

    // Eligibility 3: guest must not have completed a booking since abandoning.
    const { data: subsequent } = await admin
      .from("trips")
      .select("id")
      .eq("guest_id", trip.guest_id)
      .in("status", ["approved", "active", "completed"])
      .eq("payment_status", "captured")
      .gt("created_at", trip.cancelled_at!)
      .limit(1);
    if (subsequent?.length) continue;

    // Claim the row before sending — prevents double-send on concurrent runs.
    const { data: claimed } = await admin
      .from("trips")
      .update({ followup_sent_at: new Date().toISOString() })
      .eq("id", trip.id)
      .is("followup_sent_at", null)
      .select("id");
    if (!claimed?.length) continue; // another concurrent run already claimed it

    // Build the car-page URL with the original dates prefilled.
    const from = trip.starts_at.slice(0, 10);
    const until = trip.ends_at.slice(0, 10);
    const fromTime = trip.starts_at.slice(11, 16);
    const untilTime = trip.ends_at.slice(11, 16);
    const href = `${SITE_ORIGIN}/cars/${vehicle.id}?from=${from}&until=${until}&fromTime=${fromTime}&untilTime=${untilTime}`;

    await sendEmail({
      to: email,
      subject: `Your ${vehicle.year} ${vehicle.make} ${vehicle.model} is still available`,
      lines: [
        `You started booking the ${vehicle.year} ${vehicle.make} ${vehicle.model} but didn't finish.`,
        `Pick-up: ${fmtDate(trip.starts_at)}`,
        `Return: ${fmtDate(trip.ends_at)}`,
        "The car is still available — tap the button below to complete your booking.",
      ],
      action: { label: "Continue your booking", href },
    }).catch(() => null);

    sent++;
  }
  return sent;
}

// ---------------------------------------------------------------------------
// Google review asks (Brief: Automated Google review ask at trip end)
// ---------------------------------------------------------------------------

const GOOGLE_REVIEW_URL = "https://g.page/r/CUk1hFxZIzobEBM/review";

const GOOGLE_REVIEW_MSG_FIRST_TIME =
  "Hi, we hope the trip went well! If you have a moment, we'd love a Google review — it takes less than a minute and really helps us out. " +
  GOOGLE_REVIEW_URL;

const GOOGLE_REVIEW_MSG_REPEAT =
  "Hi, great to have you back — hope the trip went smoothly! If you have a moment, we'd love a Google review. It takes less than a minute. " +
  GOOGLE_REVIEW_URL;

/**
 * Sends a one-time in-thread Google review ask to guests whose trip completed
 * 2–48 hours ago. Runs via settle() on both page load and the daily cron.
 * Stamps google_review_asked_at before posting so concurrent runs never double-send.
 *
 * Skip rules: open damage claim, disputed trip charge, refunded payment, no email.
 */
async function sendGoogleReviewAsks(
  admin: ReturnType<typeof createAdminClient>,
  scope: string | null
): Promise<number> {
  const nowMs = Date.now();
  const windowStart = new Date(nowMs - 48 * HOUR).toISOString(); // at most 48 h ago
  const windowEnd = new Date(nowMs - 2 * HOUR).toISOString();    // at least 2 h ago

  const baseQuery = admin
    .from("trips")
    .select("id, guest_id, host_id, completed_at")
    .eq("status", "completed")
    .eq("payment_status", "captured")
    .is("google_review_asked_at", null)
    .gte("completed_at", windowStart)
    .lte("completed_at", windowEnd);

  const { data: candidates } = await (scope ? baseQuery.or(scope) : baseQuery);
  if (!candidates?.length) return 0;

  let sent = 0;
  for (const trip of candidates) {
    // Skip if there is an open damage claim on this trip.
    const { data: openClaim } = await admin
      .from("trip_claims")
      .select("id")
      .eq("trip_id", trip.id)
      .not("status", "in", '("resolved","closed")')
      .limit(1);
    if (openClaim?.length) continue;

    // Skip if any trip charge is in a disputed state.
    const { data: disputedCharge } = await admin
      .from("trip_charges")
      .select("id")
      .eq("trip_id", trip.id)
      .eq("status", "disputed")
      .limit(1);
    if (disputedCharge?.length) continue;

    // Skip if the guest has no email address.
    const { data: authUser } = await admin.auth.admin.getUserById(trip.guest_id);
    if (!authUser?.user?.email) continue;

    // Check whether this is a first-time or repeat guest (prior completed trip).
    const { data: priorTrips } = await admin
      .from("trips")
      .select("id")
      .eq("guest_id", trip.guest_id)
      .eq("status", "completed")
      .lt("completed_at", trip.completed_at!)
      .limit(1);
    const isRepeat = !!priorTrips?.length;

    // Atomically claim — prevents double-send on concurrent runs.
    const { data: claimed } = await admin
      .from("trips")
      .update({ google_review_asked_at: new Date().toISOString() })
      .eq("id", trip.id)
      .is("google_review_asked_at", null)
      .select("id");
    if (!claimed?.length) continue; // another concurrent run already claimed it

    try {
      const conversationId = await tripConversation(trip);
      if (!conversationId) throw new Error("no conversation");

      const body = isRepeat ? GOOGLE_REVIEW_MSG_REPEAT : GOOGLE_REVIEW_MSG_FIRST_TIME;
      const { error } = await admin
        .from("messages")
        .insert({ conversation_id: conversationId, sender_id: trip.host_id, body });
      if (error) throw error;

      await notify({
        userId: trip.guest_id,
        kind: "message",
        title: "New message from your host",
        body: body.length > 280 ? `${body.slice(0, 277)}…` : body,
        href: `/messages/${conversationId}`,
        tripId: trip.id,
        dedupeKey: `google-review-ask:${trip.id}`,
        actionLabel: "Open message",
      });
      sent++;
    } catch (err) {
      // Release the stamp so the next run retries.
      console.error("[google-review-ask] send failed", trip.id, err);
      await admin
        .from("trips")
        .update({ google_review_asked_at: null })
        .eq("id", trip.id);
    }
  }
  return sent;
}

/**
 * Sends a one-time email reminder to guests who received a Google review ask
 * 3–7 days ago and haven't been reminded yet.
 */
async function sendGoogleReviewReminders(
  admin: ReturnType<typeof createAdminClient>,
  scope: string | null
): Promise<number> {
  const nowMs = Date.now();
  const reminderStart = new Date(nowMs - 7 * 24 * HOUR).toISOString(); // at most 7 days ago
  const reminderEnd = new Date(nowMs - 3 * 24 * HOUR).toISOString();   // at least 3 days ago

  const baseQuery = admin
    .from("trips")
    .select("id, guest_id, vehicle_id")
    .eq("status", "completed")
    .eq("payment_status", "captured")
    .is("google_review_reminder_sent_at", null)
    .not("google_review_asked_at", "is", null)
    .gte("google_review_asked_at", reminderStart)
    .lte("google_review_asked_at", reminderEnd);

  const { data: due } = await (scope ? baseQuery.or(scope) : baseQuery);
  if (!due?.length) return 0;

  let sent = 0;
  for (const trip of due) {
    // Guest must still have an email.
    const { data: authUser } = await admin.auth.admin.getUserById(trip.guest_id);
    const email = authUser?.user?.email;
    if (!email) continue;

    // Fetch vehicle name for the subject line.
    const { data: vehicle } = await admin
      .from("vehicles")
      .select("year, make, model")
      .eq("id", trip.vehicle_id)
      .maybeSingle();

    // Atomically claim — prevents double-send on concurrent runs.
    const { data: claimed } = await admin
      .from("trips")
      .update({ google_review_reminder_sent_at: new Date().toISOString() })
      .eq("id", trip.id)
      .is("google_review_reminder_sent_at", null)
      .select("id");
    if (!claimed?.length) continue;

    const carLabel = vehicle ? `${vehicle.year} ${vehicle.make} ${vehicle.model}` : "your rental";
    await sendEmail({
      to: email,
      subject: "Quick reminder — leave us a review on Google",
      lines: [
        `We hope your trip in the ${carLabel} went smoothly.`,
        "We wanted to send one quick reminder: a Google review helps more guests find us and takes less than a minute.",
        GOOGLE_REVIEW_URL,
        "Already left one? Thank you — please ignore this.",
      ],
    }).catch(() => null);

    sent++;
  }
  return sent;
}

/** Settles one person's trips, as a guest or a host. Pages call this on load. */
export async function settleTripStatuses(userId: string) {
  // Also posts this person's due scheduled messages: one small query when none are.
  const [result] = await Promise.all([
    settle(`guest_id.eq.${userId},host_id.eq.${userId}`),
    sendDueScheduledMessages({ userId }).catch((err) => console.error("[scheduled-messages]", err)),
  ]);
  return result;
}

/** Settles every trip. The cron calls this. */
export function settleAllTrips() {
  return settle(null);
}

const HOUR = 60 * 60 * 1000;

/**
 * Cron: reminds guests and hosts about pick-ups in the next day and guests
 * about returns in the next 3 hours. Each trip is claimed before the notice
 * goes out, so it's only reminded once.
 */
export async function sendTripReminders() {
  const admin = createAdminClient();
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();

  const { data: pickups } = await admin
    .from("trips")
    .update({ pickup_reminded_at: iso(now) })
    .eq("status", "approved")
    .eq("payment_status", "captured")
    .is("pickup_reminded_at", null)
    .gt("starts_at", iso(now))
    .lte("starts_at", iso(now + 24 * HOUR))
    .select("id");

  const { data: returns } = await admin
    .from("trips")
    .update({ return_reminded_at: iso(now) })
    .in("status", ["approved", "active"])
    .eq("payment_status", "captured")
    .is("return_reminded_at", null)
    .gt("ends_at", iso(now))
    .lte("ends_at", iso(now + 3 * HOUR))
    .select("id");

  await Promise.all([
    ...(pickups ?? []).map((t) => notifyTrip(t.id, "pickup_soon")),
    ...(returns ?? []).map((t) => notifyTrip(t.id, "return_soon")),
  ]);
  return { pickups: pickups?.length ?? 0, returns: returns?.length ?? 0 };
}

type ReviewableTrip = Pick<Trip, "id" | "ends_at" | "completed_at"> & { reviews: { kind: string }[] };

/**
 * Cron: reminds hosts who haven't rated the guest, about 7 days and about 1 day
 * before reviews close. Guests have no deadline, so they get no reminder. Each
 * reminder has its own key, so notify sends it once however often this runs.
 */
export async function sendReviewReminders(now = new Date()) {
  const admin = createAdminClient();
  const opened = new Date(now.getTime() - HOST_REVIEW_DAYS * 86_400_000).toISOString();
  const trips = await allRows<ReviewableTrip>((from, to) =>
    admin
      .from("trips")
      .select("id, ends_at, completed_at, reviews(kind)")
      .eq("status", "completed")
      .or(`completed_at.gt.${opened},and(completed_at.is.null,ends_at.gt.${opened})`)
      .order("id")
      .range(from, to)
      .overrideTypes<ReviewableTrip[], { merge: false }>()
  );

  const due = trips.flatMap((trip) => {
    const key = hostReviewReminder(trip, now);
    return key && !trip.reviews.some((r) => r.kind === "host_to_guest") ? [{ trip, key }] : [];
  });
  await Promise.all(
    due.map(({ trip, key }) =>
      notifyTrip(trip.id, "review_deadline", { key, note: pluralize(hostReviewDaysLeft(trip, now), "day") })
    )
  );
  return { due: due.length };
}

/** Charges a held card when the host accepts a request. */
export async function capturePayment(trip: MoneyTrip) {
  if (!trip.stripe_payment_intent_id) throw new Error("Trip has no payment");
  return stripe.paymentIntents.capture(trip.stripe_payment_intent_id);
}

/**
 * A car's own day prices from fromKey on, and before untilKey when given. Read with the
 * admin client so the car page, checkout and the checkout API all price from the same rows.
 */
export async function loadDailyPrices(
  vehicleId: string,
  fromKey: string,
  untilKey?: string
): Promise<DailyPrices> {
  let query = createAdminClient()
    .from("vehicle_daily_prices")
    .select("date, price_cents")
    .eq("vehicle_id", vehicleId)
    .gte("date", fromKey);
  if (untilKey) query = query.lt("date", untilKey);
  const { data } = await query;
  return Object.fromEntries((data ?? []).map((row) => [row.date, row.price_cents]));
}
