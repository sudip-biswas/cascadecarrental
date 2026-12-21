import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendEmail } from "@/lib/email";
import { stripe } from "@/lib/stripe/server";
import { computePricing, dayRates, lastMinuteBoostPct, tripDays, type ExtraLine } from "@/lib/pricing";
import { hasConflict, loadDailyPrices, releaseStaleCheckouts } from "@/lib/trips";
import { formatBuffer, loadHostHours, tripRuleProblem } from "@/lib/trip-rules";
import { formatCurrency, zonedInstant } from "@/lib/utils";
import { driverCheck } from "@/components/checkout/rules";
import { CAR_SPOT, loadPickupSpots, quotePickup } from "@/lib/locations";
import { checkPromo } from "@/app/api/promo/check";
import { PAID_WITH_LABEL, PAY_OVER_TIME, isPayOverTime, payOverTimeEnabled, payOverTimeFor, type PaidWith } from "@/lib/pay-over-time";

const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** The car's own spot, one of the host's named spots, or an address inside the custom radius. */
const delivery = z.object({
  spot: z.string().min(1).max(64),
  address: z.string().trim().min(3).max(300).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

const schema = z.object({
  vehicleId: z.string().uuid(),
  from: dateKey,
  until: dateKey,
  rateType: z.enum(["refundable", "non_refundable"]),
  protectionPlan: z.enum(["basic", "standard", "premium"]).nullable(),
  /** The total the guest saw. If the price moved since, they get to see the new one first. */
  expectedTotalCents: z.number().int().positive(),
  /** Decides charge-now vs hold on the card form, so it has to match too. */
  expectedInstantBook: z.boolean(),
  /** Stripe ConfirmationToken id — when present, we create+confirm the PI in one step. */
  confirmationTokenId: z.string().startsWith("ctoken_").optional(),
  /** Paying over time: the card kept on file for the deposit and costs after the trip. */
  cardConfirmationTokenId: z.string().startsWith("ctoken_").optional(),
  /** The same card once its bank check (3-D Secure) is done, on the second try. */
  cardSetupIntentId: z.string().startsWith("seti_").optional(),
  fromTime: z.string().regex(/^\d{2}:\d{2}$/).default("10:00"),
  untilTime: z.string().regex(/^\d{2}:\d{2}$/).default("10:00"),
  /** Extras by id. Names and prices come from the car's own list. */
  extras: z.array(z.object({ id: z.string().uuid(), quantity: z.number().int().min(1).max(10) })).max(20).default([]),
  delivery: delivery.default({ spot: CAR_SPOT }),
  promoCode: z.string().trim().min(1).max(40).optional(),
  // Guest checkout fields — present when the caller is not authenticated.
  // Empty strings are treated as absent (anonymous booking is fine).
  guestEmail: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), z.string().email().optional()),
  guestName: z.string().trim().max(100).optional(),
  guestPhone: z.string().trim().max(30).optional(),
  guestDateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  checkoutHere: z.string().optional(),
});

function fail(error: string, status: number) {
  return NextResponse.json({ error }, { status });
}

type CardOnFile = { ok: true; paymentMethodId: string } | { ok: false; error: string } | { ok: "action"; clientSecret: string; setupIntentId: string };

/**
 * Saves the card a pay-over-time trip keeps on file, since the lender can't be
 * charged for the deposit or anything after the trip. A card that needs its
 * bank's check comes back to the browser first, then here again by its SetupIntent.
 */
async function keepCardOnFile(
  customerId: string,
  userId: string,
  tokenId: string | undefined,
  setupIntentId: string | undefined,
  returnUrl: string
): Promise<CardOnFile> {
  const missing = { ok: false, error: "Add a card for the deposit and any costs after the trip." } as const;
  try {
    if (setupIntentId) {
      const si = await stripe.setupIntents.retrieve(setupIntentId);
      const pm = typeof si.payment_method === "string" ? si.payment_method : si.payment_method?.id;
      if (si.customer !== customerId || si.metadata?.user_id !== userId || si.status !== "succeeded" || !pm) return missing;
      return { ok: true, paymentMethodId: pm };
    }
    if (!tokenId) return missing;
    const si = await stripe.setupIntents.create({
      customer: customerId,
      confirm: true,
      confirmation_token: tokenId,
      usage: "off_session",
      payment_method_types: ["card"],
      return_url: returnUrl,
      metadata: { user_id: userId, kind: "card_on_file" },
    });
    const pm = typeof si.payment_method === "string" ? si.payment_method : si.payment_method?.id;
    if (si.status === "succeeded" && pm) return { ok: true, paymentMethodId: pm };
    if (si.status === "requires_action" && si.client_secret) {
      return { ok: "action", clientSecret: si.client_secret, setupIntentId: si.id };
    }
    return { ok: false, error: "That card didn't go through. Try another." };
  } catch (err) {
    const declined = err instanceof Error && "type" in err && err.type === "StripeCardError";
    return { ok: false, error: declined ? "That card was declined. Try another." : "Couldn't save the card. Try again." };
  }
}

export async function POST(req: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail("Something's off with this booking. Refresh and try again.", 400);
  const {
    vehicleId,
    from,
    until,
    fromTime,
    untilTime,
    rateType,
    protectionPlan,
    expectedTotalCents,
    expectedInstantBook,
    confirmationTokenId,
    cardConfirmationTokenId,
    cardSetupIntentId,
    extras: pickedExtras,
    delivery: deliveryChoice,
    promoCode,
    guestEmail,
    guestName,
    guestPhone,
    guestDateOfBirth,
    checkoutHere,
  } = parsed.data;

  const admin = createAdminClient();

  // Resolve identity: authenticated session, email-based guest account, or anonymous.
  let userId: string;
  let userEmail: string | undefined;
  let isAnonymous = false;

  if (user) {
    userId = user.id;
    userEmail = user.email;
  } else if (guestEmail) {
    // Email provided: create or find an account.
    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email: guestEmail,
      email_confirm: true,
      user_metadata: { full_name: guestName ?? "" },
    });

    if (createErr) {
      // 422 is GoTrue's status for "User already registered"; also match common message variants.
      const alreadyRegistered =
        createErr.status === 422 ||
        /already (registered|exists)/i.test(createErr.message) ||
        /user with this email/i.test(createErr.message);
      if (!alreadyRegistered) return fail("Could not create account. Try again.", 500);
      // Existing account: look up the user's ID so the booking can still go through.
      const { data: list } = await admin.auth.admin.listUsers({ perPage: 1000 });
      const existing = list?.users?.find((u) => u.email?.toLowerCase() === guestEmail.toLowerCase());
      if (!existing) return fail("Could not create account. Try again.", 500);
      userId = existing.id;
      userEmail = guestEmail;
      // Fall through — booking proceeds normally for the existing account.
    } else {
      userId = created.user.id;
      userEmail = guestEmail;

      // Seed profile — admin-created users may not trigger the auto-create trigger.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (admin.from("profiles") as any).upsert(
        {
          id: userId,
          full_name: guestName ?? "",
          date_of_birth: guestDateOfBirth ?? null,
          phone: guestPhone || null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "id" }
      );
    }
  } else {
    // No email: anonymous booking. Trip is recoverable via access_token.
    // `is_anonymous` exists in GoTrue but not in the supabase-js TS types yet.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: anonUser, error: anonErr } = await (admin.auth.admin.createUser as any)({ is_anonymous: true }) as Awaited<ReturnType<typeof admin.auth.admin.createUser>>;
    if (anonErr || !anonUser) return fail("Could not start booking. Try again.", 500);
    userId = anonUser.user.id;
    userEmail = undefined;
    isAnonymous = true;

    // Seed minimal profile so the rest of the checkout can find it.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (admin.from("profiles") as any).upsert(
      {
        id: userId,
        full_name: guestName?.trim() ?? "",
        date_of_birth: guestDateOfBirth ?? null,
        phone: guestPhone || null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      { onConflict: "id" }
    );
  }

  // Persist phone for logged-in users and existing-account guest checkouts.
  // Brand-new guest accounts are covered by the profile upsert above.
  // Never overwrites a phone already on the profile.
  if (guestPhone && !isAnonymous) {
    const { data: ep } = await admin.from("profiles").select("phone").eq("id", userId).maybeSingle();
    if (!ep?.phone) {
      await admin.from("profiles").update({ phone: guestPhone }).eq("id", userId);
    }
  }

  const startsAt = zonedInstant(from, fromTime);
  const endsAt = zonedInstant(until, untilTime);
  if (endsAt <= startsAt) return fail("The return date has to be after pick-up.", 400);

  const { data: vehicle } = await admin
    .from("vehicles")
    .select("*")
    .eq("id", vehicleId)
    .eq("status", "listed")
    .single();
  if (!vehicle) return fail("This car isn't available any more.", 404);
  if (vehicle.host_id === userId) return fail("You can't book your own car.", 400);

  const days = tripDays(startsAt, endsAt);
  const broken = tripRuleProblem(
    { ...vehicle, hours: await loadHostHours(admin, vehicle.host_id) },
    startsAt,
    endsAt
  );
  if (broken) return fail(broken, 400);

  await releaseStaleCheckouts(vehicleId, userId);
  if (await hasConflict(vehicleId, startsAt, endsAt, vehicle.trip_buffer_hours)) {
    // A clash that only the buffer causes isn't someone else's booking.
    const bufferOnly = vehicle.trip_buffer_hours > 0 && !(await hasConflict(vehicleId, startsAt, endsAt));
    return fail(
      bufferOnly
        ? `The host needs ${formatBuffer(vehicle.trip_buffer_hours)} between trips. Try a later pick-up or an earlier return.`
        : "Someone just booked these dates. Try others.",
      409
    );
  }

  const { data: profile } = await admin
    .from("profiles")
    .select("stripe_customer_id, full_name, date_of_birth, driving_license_verified, suspended_at, closed_at")
    .eq("id", userId)
    .single();
  if (!profile) return fail("Couldn't find your profile. Log in again.", 401);
  if (profile.closed_at) return fail("This account is closed.", 403);
  if (profile.suspended_at) return fail("Your account is on hold. Contact Cascade to book again.", 403);

  if (process.env.REQUIRE_DRIVER_CHECK === "true" && !profile.driving_license_verified) {
    return fail("Verify your driver's license on your profile before you book.", 403);
  }

  // Driver check: never blocks a booking. Underage guests pay young_driver_fee_cents per day.
  const dob = profile.date_of_birth ?? guestDateOfBirth ?? null;
  const driver = driverCheck(vehicle, dob, from);
  const youngDriverDailyCents = driver.ok
    ? driver.youngDriverDailyCents
    : vehicle.young_driver_fee_cents; // too young → still charge the fee, don't block

  // Extras are priced from the car's list, never from the request.
  let extras: ExtraLine[] = [];
  if (pickedExtras.length > 0) {
    const ids = [...new Set(pickedExtras.map((e) => e.id))];
    const { data: offered } = await admin
      .from("vehicle_extras")
      .select("id, name, per, price_cents, max_quantity, unlimited_miles")
      .eq("vehicle_id", vehicleId)
      .eq("active", true)
      .in("id", ids);
    if ((offered ?? []).length !== ids.length) {
      return fail("One of the extras isn't offered any more. Check the page again.", 409);
    }
    extras = ids.map((id) => {
      const extra = offered!.find((e) => e.id === id)!;
      const quantity = pickedExtras.filter((e) => e.id === id).reduce((sum, e) => sum + e.quantity, 0);
      return {
        id,
        name: extra.name,
        per: extra.per,
        price_cents: extra.price_cents,
        quantity: Math.min(quantity, extra.max_quantity),
        unlimited_miles: extra.unlimited_miles,
      };
    });
  }

  // Spots and their prices come from the host's own list, never from the request.
  const spots = await loadPickupSpots(admin, vehicle);
  let delivered = quotePickup(vehicle, spots, deliveryChoice, days);
  let pickupDefaulted = false;
  if (!delivered.ok) {
    // Fall back to the car's own spot — never block on a delivery issue.
    delivered = quotePickup(vehicle, spots, { spot: CAR_SPOT }, days);
    pickupDefaulted = true;
  }
  if (!delivered.ok) return fail(delivered.reason, 409); // shouldn't happen (car spot always exists)

  const spot = delivered.spot;
  const custom = spot.kind === "custom";
  // The car's own spot keeps delivery_address empty, as before: the address is the car's.
  const handover =
    spot.kind === "car"
      ? { address: null, lat: null, lng: null }
      : custom
        ? { address: deliveryChoice.address!, lat: deliveryChoice.lat!, lng: deliveryChoice.lng! }
        : { address: spot.address ?? spot.name, lat: spot.lat, lng: spot.lng };

  let promo = null;
  if (promoCode) {
    const result = await checkPromo(promoCode, userId, days);
    if (!result.ok) return fail(result.error, 409);
    promo = result.terms;
  }

  const prices = await loadDailyPrices(vehicleId, from, until);
  const pricing = computePricing({
    dailyRateCents: vehicle.daily_rate_cents,
    days,
    dayRatesCents: dayRates(vehicle.daily_rate_cents, from, days, prices),
    protectionPlan,
    rateType,
    discounts: vehicle,
    boostPct: lastMinuteBoostPct(vehicle, startsAt),
    extras,
    deliveryCents: delivered.cents,
    youngDriverDailyCents,
    promo,
  });
  if (pricing.totalCents !== expectedTotalCents) {
    return fail("The price changed. Check the new total and try again.", 409);
  }
  if (vehicle.instant_book !== expectedInstantBook) {
    return fail("The host just changed how this car is booked. Check the page again.", 409);
  }

  let customerId = profile?.stripe_customer_id;
  if (!customerId) {
    const customer = await stripe.customers.create({
      email: userEmail,
      metadata: { supabase_user_id: userId },
    });
    customerId = customer.id;
    await admin.from("profiles").update({ stripe_customer_id: customerId }).eq("id", userId);
  }

  const origin = new URL(req.url).origin;
  // The trip's id is set before the PI so it can be used as the idempotency key.
  const tripId = crypto.randomUUID();
  const returnUrl = `${origin}/trips/${tripId}?booked=1`;

  // Card, or one of the lenders the guest picked in the Payment Element.
  const token = confirmationTokenId ? await stripe.confirmationTokens.retrieve(confirmationTokenId).catch(() => null) : null;
  if (confirmationTokenId && !token) return fail("Your payment details expired. Enter them again.", 409);
  const previewType = token?.payment_method_preview?.type;
  if (previewType && previewType !== "card" && !isPayOverTime(previewType)) {
    return fail("Pay by card, Klarna, Affirm or Afterpay.", 400);
  }
  const paidWith: PaidWith = isPayOverTime(previewType) ? previewType : "card";
  if (paidWith !== "card" && !payOverTimeFor(pricing.totalCents).includes(paidWith)) {
    return fail(`${PAID_WITH_LABEL[paidWith]} doesn't take a trip of ${formatCurrency(pricing.totalCents)}. Pay by card instead.`, 400);
  }

  let cardOnFile: string | null = null;
  if (paidWith !== "card") {
    const card = await keepCardOnFile(customerId, userId, cardConfirmationTokenId, cardSetupIntentId, returnUrl);
    if (card.ok === "action") {
      return NextResponse.json({ cardAction: { clientSecret: card.clientSecret, setupIntentId: card.setupIntentId } });
    }
    if (!card.ok) return fail(card.error, 402);
    cardOnFile = card.paymentMethodId;
  }

  // Instant-book cars are charged straight away. Otherwise the payment is only
  // held until the host accepts. Card and all three lenders can hold.
  const piBase = {
    amount: pricing.totalCents,
    currency: "usd",
    customer: customerId,
    capture_method: vehicle.instant_book ? "automatic" : "manual",
    description: `${vehicle.year} ${vehicle.make} ${vehicle.model}, ${from} to ${until}`,
    metadata: {
      trip_id: tripId,
      vehicle_id: vehicleId,
      guest_id: userId,
      host_id: vehicle.host_id,
      from,
      until,
      ...(pricing.promoCode ? { promo_code: pricing.promoCode } : {}),
    },
  } as const;

  // Keeps a paying card on the customer for the deposit hold and any charges
  // after the trip. Elements sets this on cards only, so the token is matched:
  // a token that carries it gets it back, otherwise it goes on the card options.
  const keepCard = token?.setup_future_usage
    ? { setup_future_usage: token.setup_future_usage }
    : { payment_method_options: { card: { setup_future_usage: "off_session" as const } } };

  // The lenders want an address; a car rental has nothing to ship, so it's the billing one.
  const billing = token?.payment_method_preview?.billing_details;
  const shipping =
    paidWith !== "card" && !token?.shipping && billing?.name && billing.address?.line1
      ? {
          name: billing.name,
          address: {
            line1: billing.address.line1,
            line2: billing.address.line2 ?? undefined,
            city: billing.address.city ?? undefined,
            state: billing.address.state ?? undefined,
            postal_code: billing.address.postal_code ?? undefined,
            country: billing.address.country ?? "US",
          },
        }
      : undefined;

  // When a ConfirmationToken is supplied we create and confirm in one step,
  // avoiding the dual-PI conflict that arises with Elements' deferred PI.
  let paymentIntent: Awaited<ReturnType<typeof stripe.paymentIntents.create>>;
  try {
    paymentIntent = confirmationTokenId
      ? await stripe.paymentIntents.create(
          {
            ...piBase,
            ...(paidWith === "card" ? keepCard : {}),
            confirm: true,
            confirmation_token: confirmationTokenId,
            // Must match the full allowed_payment_method_types the CT was created with in Elements.
            payment_method_types: ["card", ...(payOverTimeEnabled() ? PAY_OVER_TIME : [])],
            return_url: returnUrl,
            ...(shipping ? { shipping } : {}),
          },
          { idempotencyKey: `pi-${tripId}` }
        )
      : await stripe.paymentIntents.create(
          {
            ...piBase,
            setup_future_usage: "off_session",
            // Legacy fallback (no ConfirmationToken): cards only, client confirms.
            payment_method_types: ["card"],
          },
          { idempotencyKey: `pi-${tripId}` }
        );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Payment setup failed. Try again.";
    return fail(msg, 500);
  }

  // For the confirm:true path, a declined card surfaces as requires_payment_method.
  // Don't insert a trip — the guest needs to try another payment method.
  if (confirmationTokenId && paymentIntent.status === "requires_payment_method") {
    return fail("Your card was declined. Please try another payment method.", 402);
  }

  // Access token for anonymous bookings (no session, no email).
  const accessToken = isAnonymous ? crypto.randomUUID() : undefined;

  const { data: trip, error } = await admin
    .from("trips")
    .insert({
      id: tripId,
      vehicle_id: vehicleId,
      guest_id: userId,
      host_id: vehicle.host_id,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      pickup_location: custom ? handover.address! : spot.name,
      daily_rate_cents: pricing.dailyRateCents,
      // The receipt shows a last-minute boost as part of the rental.
      base_cents: pricing.baseCents + pricing.boostCents,
      rental_cents: pricing.rentalCents,
      extras: pricing.extras.map((e) => ({
        id: e.id,
        name: e.name,
        per: e.per,
        price_cents: e.price_cents,
        quantity: e.quantity,
        total_cents: e.total_cents,
        unlimited_miles: !!e.unlimited_miles,
      })),
      extras_cents: pricing.extrasCents,
      unlimited_miles: pricing.extras.some((e) => e.unlimited_miles),
      delivery_cents: pricing.deliveryCents,
      delivery_address: handover.address,
      delivery_lat: handover.lat,
      delivery_lng: handover.lng,
      pickup_spot_id: spot.kind === "car" ? null : spot.id,
      pickup_spot_kind: spot.kind,
      pickup_spot_name: custom ? null : spot.name,
      vehicle_access: spot.vehicle_access,
      handover_note: spot.handover_note,
      young_driver_cents: pricing.youngDriverCents,
      promo_code: pricing.promoCode,
      promo_cents: pricing.promoCents,
      deposit_cents: vehicle.deposit_cents,
      subtotal_cents: pricing.subtotalCents,
      tax_cents: pricing.taxCents,
      total_cents: pricing.totalCents,
      distance_included_mi: vehicle.distance_included_mi,
      extra_mile_fee_cents: vehicle.extra_mile_fee_cents,
      rate_type: rateType,
      protection_plan: protectionPlan,
      protection_cost_cents: pricing.protectionCostCents,
      stripe_payment_intent_id: paymentIntent.id,
      // On a pay-over-time trip, the card on file rather than the lender.
      stripe_payment_method_id:
        cardOnFile ??
        (typeof paymentIntent.payment_method === "string"
          ? paymentIntent.payment_method
          : (paymentIntent.payment_method?.id ?? null)),
      paid_with: paidWith,
      payment_status: "pending",
      pay_later: false,
      status: "pending",
      // Booking flags
      access_token: accessToken ?? null,
      booked_without_email: !guestEmail,
      booked_without_dob: !guestDateOfBirth,
      pickup_defaulted: pickupDefaulted,
    })
    .select("id")
    .single();

  if (error || !trip) {
    // If the PI is already captured/held, we must NOT cancel it — the guest paid.
    // Alert loudly so it can be resolved manually.
    const isCaptured =
      paymentIntent.status === "succeeded" || paymentIntent.status === "requires_capture";
    if (isCaptured) {
      console.error(
        "[ALERT] Trip insert failed after PI captured — manual intervention required.",
        "PI:", paymentIntent.id,
        "trip:", tripId,
        "error:", error
      );
    } else {
      await stripe.paymentIntents.cancel(paymentIntent.id).catch(() => null);
    }
    // 23P01: the overlap constraint caught a booking that landed in between.
    if (error?.code === "23P01") return fail("Someone just booked these dates. Try others.", 409);
    if (isCaptured) return fail("Your payment went through but we couldn't save the booking. Contact support with reference: " + tripId, 500);
    return fail("Couldn't start the booking. Try again.", 500);
  }

  // Guest confirmation email — server-side token-hash magic link (works in any browser/device).
  if (!user && userEmail) {
    let confirmUrl: string | null = null;
    try {
      const { data: linkData } = await admin.auth.admin.generateLink({
        type: "magiclink",
        email: userEmail,
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const tokenHash = (linkData as any)?.properties?.hashed_token as string | undefined;
      if (tokenHash) {
        const nextEncoded = encodeURIComponent(`/trips/${tripId}?booked=1`);
        confirmUrl = `${origin}/confirm?token_hash=${encodeURIComponent(tokenHash)}&next=${nextEncoded}&email=${encodeURIComponent(userEmail)}`;
      }
    } catch {
      // Link generation failed; email is sent without a CTA button.
    }
    await sendEmail({
      to: userEmail,
      subject: "Your Cascade booking is confirmed",
      lines: [
        "Your booking is confirmed and your payment has been processed.",
        confirmUrl ? "Tap the button below to view and manage your trip." : "Sign in at cascadecarrental.com to view and manage your trip.",
      ],
      ...(confirmUrl ? { action: { label: "View your booking", href: confirmUrl } } : {}),
    });
  }

  // Host notification email.
  const { data: hostAuthUser } = await admin.auth.admin.getUserById(vehicle.host_id);
  const hostEmail = hostAuthUser?.user?.email;
  if (hostEmail) {
    const guestDisplayName = guestName?.trim() || (profile as { full_name?: string | null }).full_name || userEmail || "A guest";
    const fmtDate = (d: string) =>
      new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
    await sendEmail({
      to: hostEmail,
      subject: `New trip booked — ${vehicle.year} ${vehicle.make} ${vehicle.model}`,
      lines: [
        `${guestDisplayName} just booked your ${vehicle.year} ${vehicle.make} ${vehicle.model}.`,
        `Pick-up: ${fmtDate(from)} at ${fromTime}`,
        `Return: ${fmtDate(until)} at ${untilTime}`,
        `${days} day${days === 1 ? "" : "s"} · ${formatCurrency(pricing.totalCents)} charged`,
      ],
      action: { label: "View trip", href: `/host/trips/${tripId}` },
    });
  }

  // Klarna, Affirm and Afterpay send the guest to their page, which comes back to the trip.
  const redirectUrl =
    paymentIntent.status === "requires_action" ? paymentIntent.next_action?.redirect_to_url?.url : undefined;
  if (redirectUrl) return NextResponse.json({ tripId: trip.id, redirectUrl });

  // For the ConfirmationToken flow: only send clientSecret if 3DS is needed.
  // For the legacy flow: always send it so the client can call confirmPayment.
  const clientSecret =
    confirmationTokenId
      ? paymentIntent.status === "requires_action" ? paymentIntent.client_secret : undefined
      : paymentIntent.client_secret;

  return NextResponse.json({
    tripId: trip.id,
    ...(clientSecret ? { clientSecret } : {}),
    ...(accessToken ? { accessToken } : {}),
  });
}
