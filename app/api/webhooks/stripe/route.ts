import { NextResponse } from "next/server";
import type Stripe from "stripe";
import { stripe } from "@/lib/stripe/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendEmail } from "@/lib/email";
import { CANCEL_REASON } from "@/lib/trip-status";
import { applyPaymentIntent } from "@/lib/trips";
import { handleIdentityEvent } from "@/lib/identity";
import { notifyTripLater } from "@/lib/notify";

const origin = process.env.NEXT_PUBLIC_SITE_URL ?? "https://cascadecarrental.com";

export async function POST(req: Request) {
  const body = await req.text();
  const signature = req.headers.get("stripe-signature");
  if (!signature) {
    return NextResponse.json({ error: "Missing signature" }, { status: 400 });
  }

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(body, signature, process.env.STRIPE_WEBHOOK_SECRET!);
  } catch {
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  // Driver verification events are handled on their own.
  if (await handleIdentityEvent(event)) return NextResponse.json({ received: true });

  switch (event.type) {
    case "payment_intent.succeeded":
    case "payment_intent.amount_capturable_updated": {
      const pi = event.data.object;
      await applyPaymentIntent(pi);
      // Send booking-confirmation emails for trips that weren't covered by the
      // checkout API (3-D Secure and pay-over-time redirect completions).
      await sendBookingConfirmationEmails(pi);
      break;
    }

    case "payment_intent.payment_failed": {
      const pi = event.data.object;
      await applyPaymentIntent(pi);
      await sendPaymentFailedEmail(pi);
      break;
    }

    case "payment_intent.canceled":
      await applyPaymentIntent(event.data.object);
      break;

    case "charge.refunded": {
      // Full refunds made from the Stripe dashboard.
      const charge = event.data.object;
      const paymentIntentId =
        typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id;
      if (charge.refunded && paymentIntentId) {
        const admin = createAdminClient();
        const now = new Date().toISOString();
        await admin
          .from("trips")
          .update({ payment_status: "refunded", updated_at: now })
          .eq("stripe_payment_intent_id", paymentIntentId);
        // A trip that hasn't started is off once its money is back.
        const { data: called } = await admin
          .from("trips")
          .update({ status: "cancelled_host", cancellation_reason: CANCEL_REASON.refunded, cancelled_at: now })
          .eq("stripe_payment_intent_id", paymentIntentId)
          .in("status", ["pending", "approved"])
          .select("id");
        for (const trip of called ?? []) notifyTripLater(trip.id, "cancelled_by_cascade");
      }
      break;
    }
  }

  return NextResponse.json({ received: true });
}

/**
 * Sends guest-confirmation + host-notification emails for a trip that completed
 * payment outside the synchronous checkout API (3DS, Klarna, Affirm, Afterpay).
 *
 * Skipped when confirmation_email_sent_at is already set (the checkout API sent
 * them for the common card-without-3DS path) or when the trip has no access_token
 * (signed-in users who already received a session-based confirmation).
 */
async function sendBookingConfirmationEmails(pi: Stripe.PaymentIntent) {
  const admin = createAdminClient();

  const { data: trip } = await admin
    .from("trips")
    .select("id, guest_id, host_id, access_token, confirmation_email_sent_at, starts_at, ends_at, total_cents, vehicle:vehicles(year, make, model)")
    .eq("stripe_payment_intent_id", pi.id)
    .maybeSingle();
  if (!trip || trip.confirmation_email_sent_at) return; // already sent or trip not found

  const now = new Date().toISOString();

  // Guest email (only for guest-checkout bookings that have an access_token).
  if (trip.access_token) {
    const { data: authUser } = await admin.auth.admin.getUserById(trip.guest_id);
    const guestEmail = authUser?.user?.email;
    if (guestEmail) {
      const tripUrl = `${origin}/trips/${trip.id}?booked=1&access_token=${trip.access_token}`;
      await sendEmail({
        to: guestEmail,
        subject: "Your Cascade booking is confirmed",
        lines: [
          "Your booking is confirmed and your payment has been processed.",
          "Tap the button below to view and manage your trip.",
        ],
        action: { label: "View your booking", href: tripUrl },
      }).catch(() => null);
    }
  }

  // Host email.
  const { data: hostAuthUser } = await admin.auth.admin.getUserById(trip.host_id);
  const hostEmail = hostAuthUser?.user?.email;
  const vehicle = trip.vehicle as { year: number; make: string; model: string } | null;
  if (hostEmail && vehicle) {
    const fmtDate = (d: string) =>
      new Date(d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
    await sendEmail({
      to: hostEmail,
      subject: `New trip booked — ${vehicle.year} ${vehicle.make} ${vehicle.model}`,
      lines: [
        `A guest just booked your ${vehicle.year} ${vehicle.make} ${vehicle.model}.`,
        `Pick-up: ${fmtDate(trip.starts_at)}`,
        `Return: ${fmtDate(trip.ends_at)}`,
      ],
      action: { label: "View trip", href: `${origin}/host/trips/${trip.id}` },
    }).catch(() => null);
  }

  // Stamp so we don't send twice.
  await admin.from("trips").update({ confirmation_email_sent_at: now }).eq("id", trip.id);
}

/**
 * Notifies the guest when their payment failed after completing the checkout
 * flow (e.g., 3DS declined, card network rejection after initial auth).
 */
async function sendPaymentFailedEmail(pi: Stripe.PaymentIntent) {
  const guestId = pi.metadata?.guest_id;
  if (!guestId) return;

  const admin = createAdminClient();
  const { data: authUser } = await admin.auth.admin.getUserById(guestId);
  const email = authUser?.user?.email;
  if (!email) return;

  // Find the trip to link back to checkout.
  const { data: trip } = await admin
    .from("trips")
    .select("id, vehicle:vehicles(id, make, model, year)")
    .eq("stripe_payment_intent_id", pi.id)
    .maybeSingle();

  const vehicle = trip?.vehicle as { id: string; make: string; model: string; year: number } | null;
  await sendEmail({
    to: email,
    subject: "Your payment didn't go through",
    lines: [
      vehicle
        ? `Your payment for the ${vehicle.year} ${vehicle.make} ${vehicle.model} didn't go through.`
        : "Your payment didn't go through.",
      "Please try again with a different payment method.",
    ],
    ...(vehicle ? { action: { label: "Try again", href: `${origin}/cars/${vehicle.id}` } } : {}),
  }).catch(() => null);
}
