"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AddressElement, Elements, PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";
import type { Appearance, StripeElements } from "@stripe/stripe-js";
import { ArrowLeft, CalendarDays, Clock, CreditCard, Lock, MapPin, Phone, Shield, User } from "lucide-react";
import { getStripe } from "@/lib/stripe/client";
import {
  NON_REFUNDABLE_DISCOUNT,
  PROTECTION_DAILY_CENTS,
  PROTECTION_PLAN_NAMES,
  PROTECTION_OUT_OF_POCKET,
  computePricing,
  countPeakDays,
  dayRates,
  lastMinuteBoostPct,
  tripDays,
  type DailyPrices,
  type DeliverySettings,
  type PricingResult,
  type ProtectionPlan,
  type RateType,
} from "@/lib/pricing";
import { carPath } from "@/lib/site";
import { guestHostName } from "@/lib/host";
import { cn, formatCurrency, formatDateTime, formatPrice, formatRange, pluralize, toDateKey, zonedInstant } from "@/lib/utils";
import { Container, Divider, Fact, Tile } from "@/components/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Choice, Notice, Section } from "./parts";
import { ExtrasSection, type CheckoutExtra } from "./ExtrasSection";
import { DeliverySection, type Place } from "./DeliverySection";
import { DriverSection } from "./DriverSection";
import { PromoField, type AppliedPromo } from "./PromoField";
import { driverCheck, needsAge, type DriverRules } from "./rules";
import { DEPOSIT_RELEASE_HOURS, TOLL_WINDOW_DAYS } from "@/lib/charge-windows";
import { CAR_SPOT, quotePickup, type PickupChoice, type PickupOption } from "@/lib/locations";
import { PAID_WITH_LABEL, PAY_OVER_TIME, isPayOverTime, payOverTimeEnabled } from "@/lib/pay-over-time";
import { CardOnFile, PayOverTimeNote, pendingNoteKey } from "./PayOverTime";
import { beginCheckout, conversion } from "@/lib/gtag";
import { pixelInitiateCheckout, pixelPurchase } from "@/lib/pixel";

export interface CheckoutVehicle extends DeliverySettings, DriverRules {
  id: string;
  make: string;
  model: string;
  year: number;
  trim: string | null;
  location_name: string;
  daily_rate_cents: number;
  weekly_discount_pct: number;
  monthly_discount_pct: number;
  three_day_discount_pct: number;
  two_week_discount_pct: number;
  three_week_discount_pct: number;
  last_minute_boost_pct: number;
  distance_included_mi: number;
  instant_book: boolean;
  deposit_cents: number;
  vehicle_images: { url: string; is_cover: boolean; position: number }[];
  host: { full_name: string; display_name: string | null } | null;
}

interface Props {
  vehicle: CheckoutVehicle;
  from: string;
  until: string;
  fromTime: string;
  untilTime: string;
  initialRate: RateType;
  /** The host's own prices for the trip's days. */
  dailyPrices: DailyPrices;
  /** The car's active extras. */
  extras: CheckoutExtra[];
  /** Where the guest can get the car: its own spot first, then the host's spots. */
  pickup: PickupOption[];
  /** The spot picked on the car page. */
  initialSpot?: string;
  driver: {
    userId: string;
    dateOfBirth: string | null;
    /** REQUIRE_DRIVER_CHECK is on and their license isn't verified yet. */
    licenseRequired: boolean;
  } | null;
  checkoutHere: string;
  /** Shown first, like a lender that said no on the way back here. */
  paymentNotice?: string;
}

/** What the server needs on top of dates, rate and protection. */
interface AddOnRequest {
  extras: { id: string; quantity: number }[];
  delivery: PickupChoice | null;
  promoCode: string | null;
}

const appearance: Appearance = {
  theme: "flat",
  variables: {
    fontFamily: "Geist, system-ui, sans-serif",
    fontSizeBase: "16px",
    colorPrimary: "#111111",
    colorText: "#111111",
    colorTextSecondary: "#4A4D55",
    colorTextPlaceholder: "#8A8E98",
    colorBackground: "#FFFFFF",
    colorDanger: "#B3261E",
    borderRadius: "14px",
    spacingUnit: "4px",
  },
  rules: {
    ".Input": { backgroundColor: "#F3F4F6", border: "none", padding: "14px 16px" },
    ".Input:focus": { backgroundColor: "#FFFFFF", boxShadow: "0 0 0 2px #111111" },
    ".Label": { fontWeight: "600", color: "#4A4D55" },
    ".Tab": { backgroundColor: "#F3F4F6", border: "none" },
    ".Tab--selected": { backgroundColor: "#111111", color: "#FFFFFF" },
  },
};

const fonts = [{ cssSrc: "https://fonts.googleapis.com/css2?family=Geist:wght@400;600;700&display=swap" }];

/** Card, plus Klarna, Affirm and Afterpay. Stripe only shows the ones that take the trip's total. */
const PAYMENT_TYPES = ["card", ...(payOverTimeEnabled() ? PAY_OVER_TIME : [])];

const PLANS: { id: ProtectionPlan | null; name: string }[] = [
  { id: null, name: "No protection" },
  { id: "basic", name: PROTECTION_PLAN_NAMES.basic },
  { id: "standard", name: PROTECTION_PLAN_NAMES.standard },
  { id: "premium", name: PROTECTION_PLAN_NAMES.premium },
];

const RATES: { id: RateType; name: string; desc: string }[] = [
  {
    id: "non_refundable",
    name: `Pay now, save ${Math.round(NON_REFUNDABLE_DISCOUNT * 100)}%`,
    desc: "Free to cancel for 24 hours after it's confirmed. No refund after that.",
  },
  {
    id: "refundable",
    name: "Free cancellation until pick-up",
    desc: "Full price. Cancel any time before pick-up for a full refund.",
  },
];

function coverOf(vehicle: CheckoutVehicle) {
  const images = [...vehicle.vehicle_images].sort(
    (a, b) => Number(b.is_cover) - Number(a.is_cover) || a.position - b.position
  );
  return images[0]?.url ?? null;
}

export function CheckoutForm({ vehicle, from, until, fromTime, untilTime, initialRate, dailyPrices, extras, pickup, initialSpot, driver, checkoutHere, paymentNotice }: Props) {
  const isAuthenticated = driver !== null;
  const [rateType, setRateType] = useState<RateType>(initialRate);
  const [plan, setPlan] = useState<ProtectionPlan | null>(null);
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [spot, setSpot] = useState(() => (pickup.some((o) => o.id === initialSpot) ? initialSpot! : CAR_SPOT));
  const [place, setPlace] = useState<Place | null>(null);
  const [promo, setPromo] = useState<AppliedPromo | null>(null);
  const [dateOfBirth, setDateOfBirth] = useState(driver?.dateOfBirth ?? null);
  const [guestName, setGuestName] = useState("");
  const [guestEmail, setGuestEmail] = useState("");
  const [guestPhone, setGuestPhone] = useState("");

  const start = zonedInstant(from, fromTime);
  const end = zonedInstant(until, untilTime);
  const days = tripDays(start, end);

  const check = driverCheck(vehicle, dateOfBirth, from);
  const youngDriverDailyCents = check.ok ? check.youngDriverDailyCents : vehicle.young_driver_fee_cents;
  const custom = pickup.find((o) => o.id === spot)?.kind === "custom";
  const delivery: PickupChoice | null = custom ? (place ? { spot, ...place } : null) : { spot };
  const deliveryResult = delivery ? quotePickup(vehicle, pickup, delivery, days) : null;
  const picked = extras
    .filter((e) => (quantities[e.id] ?? 0) > 0)
    .map((e) => ({
      id: e.id,
      name: e.name,
      per: e.per,
      price_cents: e.price_cents,
      quantity: quantities[e.id],
      unlimited_miles: e.unlimited_miles,
    }));

  const pricing = computePricing({
    dailyRateCents: vehicle.daily_rate_cents,
    days,
    dayRatesCents: dayRates(vehicle.daily_rate_cents, from, days, dailyPrices),
    protectionPlan: plan,
    rateType,
    discounts: vehicle,
    boostPct: lastMinuteBoostPct(vehicle, start),
    extras: picked,
    deliveryCents: deliveryResult?.ok ? deliveryResult.cents : 0,
    youngDriverDailyCents,
    promo,
    peakDays: countPeakDays(from, days, dailyPrices),
  });

  const request: AddOnRequest = {
    extras: picked.map((e) => ({ id: e.id, quantity: e.quantity })),
    delivery,
    promoCode: promo?.code ?? null,
  };

  const addOns = (
    <>
      {driver ? (
        <DriverSection
          check={check}
          licenseRequired={driver.licenseRequired}
        />
      ) : (
        <Section icon={<User />} iconTone="bg-mint" title="Contact info">
          <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-[13px] font-semibold text-slate">Full name <span aria-hidden="true" className="text-error">*</span></span>
              <Input
                type="text"
                value={guestName}
                onChange={(e) => setGuestName(e.target.value)}
                placeholder="Jane Smith"
                autoComplete="name"
                required
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[13px] font-semibold text-slate">Email <span aria-hidden="true" className="text-error">*</span></span>
              <Input
                type="email"
                value={guestEmail}
                onChange={(e) => setGuestEmail(e.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
                required
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[13px] font-semibold text-slate">Phone (optional)</span>
              <Input
                type="tel"
                value={guestPhone}
                onChange={(e) => setGuestPhone(e.target.value)}
                placeholder="+1 (555) 000-0000"
                autoComplete="tel"
              />
            </label>
            {needsAge(vehicle) && (
              <label className="flex flex-col gap-1">
                <span className="text-[13px] font-semibold text-slate">Date of birth <span className="font-normal">(optional)</span></span>
                <Input
                  type="date"
                  defaultValue={dateOfBirth ?? ""}
                  max={toDateKey(new Date())}
                  onChange={(e) => setDateOfBirth(e.target.value || null)}
                  onBlur={(e) => setDateOfBirth(e.target.value || null)}
                  aria-label="Date of birth"
                />
                <p className="text-[13px] text-slate">We&apos;ll confirm it from your driver&apos;s licence after booking.</p>
              </label>
            )}
          </div>
          <p className="text-sm text-slate">
            We&apos;ll ask for a photo of your licence after booking — your reservation is never blocked by an upload problem.
          </p>
        </Section>
      )}
      {pickup.length > 1 && (
        <DeliverySection
          options={pickup}
          days={days}
          spot={spot}
          place={place}
          quote={deliveryResult}
          onSpot={setSpot}
          onPlace={setPlace}
        />
      )}
      <ExtrasSection
        extras={extras}
        quantities={quantities}
        days={days}
        onChange={(id, quantity) => setQuantities((q) => ({ ...q, [id]: quantity }))}
      />
    </>
  );

  return (
    <Elements
      stripe={getStripe()}
      options={{
        mode: "payment",
        amount: pricing.totalCents,
        currency: "usd",
        captureMethod: vehicle.instant_book ? "automatic" : "manual",
        // Cards are kept for the deposit hold and charges after the trip. Set
        // per card, since the lenders can't be kept and would be hidden otherwise.
        paymentMethodOptions: { card: { setup_future_usage: "off_session" } },
        allowedPaymentMethodTypes: PAYMENT_TYPES,
        appearance,
        fonts,
      }}
    >
      <CheckoutLayout
        paymentNotice={paymentNotice}
        vehicle={vehicle}
        from={from}
        until={until}
        fromTime={fromTime}
        untilTime={untilTime}
        checkoutHere={checkoutHere}
        isAuthenticated={isAuthenticated}
        guestName={guestName}
        guestEmail={guestEmail}
        guestPhone={guestPhone}
        guestDateOfBirth={isAuthenticated ? null : dateOfBirth}
        start={start}
        end={end}
        pricing={pricing}
        rateType={rateType}
        onRateType={setRateType}
        plan={plan}
        onPlan={setPlan}
        addOns={addOns}
        promoField={
          <PromoField trip={{ vehicleId: vehicle.id, from, until, fromTime, untilTime }} promo={promo} onPromo={setPromo} />
        }
        request={request}
        deliveryLabel={deliveryResult?.ok && !custom ? `Delivery to ${deliveryResult.spot.name}` : "Delivery"}
      />
    </Elements>
  );
}

function CheckoutLayout({
  paymentNotice,
  vehicle,
  from,
  until,
  fromTime,
  untilTime,
  checkoutHere,
  isAuthenticated,
  guestName,
  guestEmail,
  guestPhone,
  guestDateOfBirth,
  start,
  end,
  pricing,
  rateType,
  onRateType,
  plan,
  onPlan,
  addOns,
  promoField,
  request,
  deliveryLabel,
}: Omit<Props, "initialRate" | "dailyPrices" | "extras" | "pickup" | "initialSpot" | "driver"> & {
  isAuthenticated: boolean;
  guestName: string;
  guestEmail: string;
  guestPhone: string;
  guestDateOfBirth: string | null;
  start: Date;
  end: Date;
  pricing: PricingResult;
  rateType: RateType;
  onRateType: (rate: RateType) => void;
  plan: ProtectionPlan | null;
  onPlan: (plan: ProtectionPlan | null) => void;
  addOns: ReactNode;
  promoField: ReactNode;
  request: AddOnRequest;
  deliveryLabel: string;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const router = useRouter();
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(paymentNotice ?? null);
  const [busy, setBusy] = useState(false);
  const [guestBooked, setGuestBooked] = useState<{
    email: string | null;
    tripId: string;
    totalCents: number;
    accessToken?: string;
  } | null>(null);

  // Show an error if Stripe hasn't loaded after 8 seconds.
  const stripeRef = useRef(stripe);
  useEffect(() => { stripeRef.current = stripe; }, [stripe]);
  useEffect(() => {
    const timer = setTimeout(() => {
      if (!stripeRef.current) setError("Payment couldn't load. Refresh and try again.");
    }, 8000);
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // After a guest booking: fire GTM purchase + Google Ads conversion events.
  // The confirmation email contains a token-hash magic link that works in any browser/device.
  useEffect(() => {
    if (!guestBooked) return;

    // De-duplicate: only fire once per trip UUID.
    const key = `gtm_purchase_${guestBooked.tripId}`;
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, "1");
    } catch { /* storage blocked — fire anyway */ }

    const value = guestBooked.totalCents / 100;
    const txId = guestBooked.tripId;

    // GTM purchase event
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({ event: "purchase", value, currency: "USD", transaction_id: txId });

    // Google Ads conversion
    conversion(value, txId);
    // Meta + OpenAI pixels
    pixelPurchase(value, txId);
  }, [guestBooked]);
  // What's picked in the Payment Element, and the card form a lender needs beside it.
  const [method, setMethod] = useState("card");
  const [cardElements, setCardElements] = useState<StripeElements | null>(null);
  const onCardElements = useCallback((e: StripeElements | null) => setCardElements(e), []);
  const lender = isPayOverTime(method) ? method : null;

  const hostName = guestHostName(vehicle.host, "the host");
  const total = formatCurrency(pricing.totalCents);
  const cta = vehicle.instant_book ? `Book · ${total}` : `Request to book · ${total}`;
  const holdNote = vehicle.instant_book
    ? `Instant book: you pay with ${lender ? PAID_WITH_LABEL[lender] : "your card"} now and the car is yours.`
    : `${lender ? `${PAID_WITH_LABEL[lender]} holds the payment` : "Your card is held"} now, charged only if ${hostName} accepts. If they say no or don't answer, the hold is released.`;
  const miles = pricing.extras.some((e) => e.unlimited_miles)
    ? "Unlimited miles."
    : `${pluralize(vehicle.distance_included_mi * pricing.days, "mile")} included.`;
  const cover = coverOf(vehicle);
  const carUrl = `${carPath(vehicle)}?from=${from}&until=${until}`;

  // The Payment Element needs to know the amount to offer the right payment methods.
  useEffect(() => {
    elements?.update({ amount: pricing.totalCents });
  }, [elements, pricing.totalCents]);

  async function pay() {
    if (busy || !!guestBooked) return;
    if (!stripe || !elements) {
      setError("Payment couldn't load. Refresh and try again.");
      return;
    }
    setError(null);
    setBusy(true);
    beginCheckout(pricing.totalCents / 100);
    pixelInitiateCheckout(pricing.totalCents / 100);

    const stop = (message: string) => {
      setError(message);
      setBusy(false);
    };

    // Step 1: validate the forms. This surfaces "card number incomplete" etc.
    const { error: submitError } = await elements.submit();
    if (submitError) return stop(submitError.message ?? "Check your payment details.");
    if (lender) {
      if (!cardElements) return stop("Add a card for the deposit and any costs after the trip.");
      const { error: cardError } = await cardElements.submit();
      if (cardError) return stop(cardError.message ?? "Check the card details.");
    }

    // Step 2: collect the details into ConfirmationTokens so the server can create
    // and confirm the PaymentIntent in one step — avoids the dual-PI conflict.
    const { confirmationToken, error: tokenError } = await stripe.createConfirmationToken({ elements });
    if (tokenError) return stop(tokenError.message ?? "Check your payment details.");
    let cardToken: string | undefined;
    if (lender && cardElements) {
      const { confirmationToken: card, error: cardTokenError } = await stripe.createConfirmationToken({ elements: cardElements });
      if (cardTokenError) return stop(cardTokenError.message ?? "Check the card details.");
      cardToken = card.id;
    }

    const guestFields = !isAuthenticated
      ? {
          guestName: guestName.trim(),
          guestEmail: guestEmail.trim(),
          ...(guestPhone.trim() ? { guestPhone: guestPhone.trim() } : {}),
          ...(guestDateOfBirth ? { guestDateOfBirth } : {}),
          checkoutHere,
        }
      : {};

    const book = (card: { cardConfirmationTokenId?: string; cardSetupIntentId?: string }) =>
      fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vehicleId: vehicle.id,
          from,
          until,
          fromTime,
          untilTime,
          rateType,
          protectionPlan: plan,
          extras: request.extras,
          delivery: request.delivery ?? { spot: CAR_SPOT },
          ...(request.promoCode ? { promoCode: request.promoCode } : {}),
          expectedTotalCents: pricing.totalCents,
          expectedInstantBook: vehicle.instant_book,
          confirmationTokenId: confirmationToken.id,
          ...card,
          ...guestFields,
        }),
      });
    let res = await book({ cardConfirmationTokenId: cardToken });
    let data = await res.json().catch(() => ({}));

    // The card on file needs its bank's check first; then book again with it saved.
    if (res.ok && data.cardAction) {
      const { clientSecret: cardSecret, setupIntentId } = data.cardAction as { clientSecret: string; setupIntentId: string };
      const { error: cardActionError } = await stripe.handleNextAction({ clientSecret: cardSecret });
      if (cardActionError) return stop(cardActionError.message ?? "The card check didn't go through. Try another card.");
      res = await book({ cardSetupIntentId: setupIntentId });
      data = await res.json().catch(() => ({}));
    }
    if (!res.ok) {
      if (res.status === 409) router.refresh();
      return stop(data.error ?? "Couldn't start the booking. Try again.");
    }

    const { tripId, clientSecret, redirectUrl, accessToken } = data as { tripId: string; clientSecret?: string; redirectUrl?: string; accessToken?: string };
    const tripUrl = `/trips/${tripId}?booked=1`;

    // Klarna, Affirm and Afterpay finish on their own page, which comes back to the trip.
    // The note waits until then, so a payment that doesn't go through sends nothing.
    if (redirectUrl) {
      if (note.trim()) {
        try {
          sessionStorage.setItem(pendingNoteKey(tripId), note.trim());
        } catch {
          // No storage: the note is lost, the booking isn't.
        }
      }
      window.location.assign(redirectUrl);
      return;
    }

    // clientSecret is only present when 3-D Secure authentication is required.
    if (clientSecret) {
      const { error: actionError } = await stripe.handleNextAction({ clientSecret });
      if (actionError) return stop(actionError.message ?? "The payment didn't go through. Nothing was charged.");
    }

    if (note.trim() && isAuthenticated) {
      await fetch("/api/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: note.trim(), tripId }),
      }).catch(() => null);
    }

    if (isAuthenticated) {
      router.push(tripUrl);
    } else {
      setBusy(false);
      setGuestBooked({
        email: guestEmail.trim() || null,
        tripId,
        totalCents: pricing.totalCents,
        ...(accessToken ? { accessToken } : {}),
      });
    }
  }

  const payButton = (
    <Button
      size="lg"
      className="h-[60px] w-full text-[18px]"
      disabled={busy || !!guestBooked}
      onClick={pay}
    >
      {busy ? "Working on it…" : cta}
    </Button>
  );

  return (
    <div className="pb-40 lg:pb-16">
      <Container className="flex flex-wrap items-center justify-between gap-3 pt-6">
        <Button asChild variant="outline" size="sm">
          <Link href={carUrl}>
            <ArrowLeft />
            Back to the {vehicle.model}
          </Link>
        </Button>
        <span className="flex items-center gap-2 text-sm font-semibold text-slate">
          <Lock className="size-[18px]" strokeWidth={1.75} />
          Payments by Stripe
        </span>
      </Container>

      <Container className="flex flex-wrap items-start gap-5 pt-5">
        <main className="flex min-w-0 flex-[999_1_600px] flex-col gap-3.5">
          <h1 className="headline mb-1.5 text-[clamp(40px,5.4vw,80px)]">Almost yours.</h1>

          <Tile tone="white" className="flex items-center gap-3.5 p-2 lg:hidden">
            {cover && (
              <Image src={cover} alt="" width={76} height={60} className="h-[60px] w-[76px] rounded-[15px] object-cover" />
            )}
            <span className="min-w-0">
              <span className="block truncate text-base font-extrabold">
                {vehicle.make} {vehicle.model}
                {vehicle.host ? ` · Cascade Fleet` : ""}
              </span>
              <span className="text-[13px] text-slate">{formatRange(start, end)} · 10:00</span>
            </span>
          </Tile>

          {addOns}

          <Section icon={<Shield />} iconTone="bg-lilac" title="Protection">
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] gap-2">
              {PLANS.map((p) => {
                const perDay = p.id ? PROTECTION_DAILY_CENTS[p.id] : 0;
                const cap = p.id ? PROTECTION_OUT_OF_POCKET[p.id] : undefined;
                return (
                  <Choice key={p.name} on={plan === p.id} onClick={() => onPlan(p.id)}>
                    <span className="flex w-full items-center justify-between gap-2">
                      <span className="text-[17px] font-extrabold">{p.name}</span>
                      <span className="figures text-[15px] font-bold">{p.id ? `${formatPrice(perDay)}/day` : "$0"}</span>
                    </span>
                    <span className="text-sm opacity-75">
                      {p.id
                        ? `${formatCurrency(perDay * pricing.days)} for this trip`
                        : "No damage waiver. You cover any loss yourself."}
                    </span>
                    {p.id !== null && (
                      <span className="text-xs opacity-60">
                        Max out-of-pocket: {cap === null ? "$0" : `$${(cap as number).toLocaleString()}`}
                      </span>
                    )}
                  </Choice>
                );
              })}
            </div>
            <p className="text-sm text-slate">
              $250 refundable hold placed the day before pick-up — waived with Complete. Damage waiver from Cascade Fleet LLC.
            </p>
          </Section>

          <Section icon={<Clock />} iconTone="bg-butter" title="How you pay">
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-2">
              {RATES.map((r) => (
                <Choice key={r.id} on={rateType === r.id} onClick={() => onRateType(r.id)}>
                  <span className="text-[17px] font-extrabold">{r.name}</span>
                  <span className="text-sm opacity-75">{r.desc}</span>
                </Choice>
              ))}
            </div>
          </Section>

          {guestBooked ? (
            <div className="flex flex-col gap-4 rounded-[24px] bg-sky p-6">
              <p className="text-[22px] font-extrabold">You&apos;re booked!</p>
              {guestBooked.email ? (
                <p className="text-[15px] text-sky-ink">
                  Confirmation sent to <strong>{guestBooked.email}</strong>.
                </p>
              ) : (
                <p className="text-[15px] text-sky-ink">Your booking is confirmed.</p>
              )}
              <Link
                href={
                  guestBooked.accessToken
                    ? `/trips/${guestBooked.tripId}?access_token=${guestBooked.accessToken}&booked=1`
                    : `/trips/${guestBooked.tripId}?booked=1`
                }
                className="text-[15px] font-semibold underline"
              >
                View your booking →
              </Link>
            </div>
          ) : (
            <Section icon={<CreditCard />} iconTone="bg-sky" title="Payment">
              <PaymentElement options={{ layout: "tabs" }} onChange={(e) => setMethod(e.value.type)} />
              {lender ? (
                <>
                  <AddressElement options={{ mode: "billing", allowedCountries: ["US"] }} />
                  <div className="flex flex-col gap-2 rounded-[18px] bg-board p-3.5">
                    <span className="text-[15px] font-extrabold">Card on file</span>
                    <span className="text-sm text-slate">
                      {PAID_WITH_LABEL[lender]} pays for the trip. The {vehicle.deposit_cents > 0 ? "deposit hold and any " : ""}costs
                      after it, like tolls or fuel, go on a card. Nothing is charged to it now.
                    </span>
                    <CardOnFile appearance={appearance} fonts={fonts} onElements={onCardElements} />
                  </div>
                </>
              ) : (
                <p className="text-sm text-slate">
                  Your card is saved to your account for this trip&apos;s deposit and any costs after it, like tolls or fuel.
                </p>
              )}
              {isAuthenticated && (
                <label className="flex flex-col gap-1.5 rounded-[16px] bg-board px-3.5 py-3">
                  <span className="text-[13px] font-semibold text-slate">Note to {hostName} (optional)</span>
                  <textarea
                    rows={2}
                    maxLength={2000}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="When you land, where you'd like to meet…"
                    className="w-full resize-none bg-transparent text-base outline-none placeholder:text-quiet"
                  />
                </label>
              )}
            </Section>
          )}
        </main>

        <aside className="flex min-w-0 flex-[1_1_360px] flex-col gap-3.5 rounded-[30px] bg-white p-5 lg:sticky lg:top-4">
          <div className="hidden items-center gap-3.5 lg:flex">
            {cover && (
              <Image src={cover} alt="" width={108} height={84} className="h-[84px] w-[108px] rounded-[16px] object-cover" />
            )}
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="font-display text-[24px] font-extrabold leading-tight">
                {vehicle.make} {vehicle.model}
              </span>
              <span className="text-sm text-slate">
                {[`${vehicle.year}${vehicle.trim ? ` ${vehicle.trim}` : ""}`, vehicle.host ? "Cascade Fleet" : null, vehicle.location_name]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Fact label="Pick-up" value={formatDateTime(start)} />
            <Fact label="Return" value={formatDateTime(end)} />
          </div>
          <p className="flex items-start gap-2 text-[13px] leading-snug text-slate">
            <MapPin className="mt-px size-4 shrink-0" strokeWidth={1.75} />
            Free delivery to SeaTac Airport and nearby hotels — we meet you at the car. We confirm your exact spot after booking.
          </p>

          <Breakdown pricing={pricing} plan={plan} deliveryLabel={deliveryLabel} />
          <PayOverTimeNote amountCents={pricing.totalCents} standalone={false} />
          {promoField}

          {error && <Notice>{error}</Notice>}

          <div className="hidden lg:block">{payButton}</div>
          <p className="flex gap-2.5 rounded-[18px] bg-sky p-3.5 text-sm leading-[1.45] text-sky-ink">
            <Clock className="size-5 shrink-0" strokeWidth={1.75} />
            <span>
              {holdNote} {miles}
            </span>
          </p>
          {vehicle.deposit_cents > 0 && plan !== "premium" && (
            <Notice tone="peach">
              A {formatPrice(vehicle.deposit_cents)} deposit hold is placed on your card the day before pick-up and released within {DEPOSIT_RELEASE_HOURS} hours after your return. It&apos;s a hold, not a charge. Waived with Complete.
            </Notice>
          )}
          <p className="px-1 text-[13px] leading-snug text-slate">
            Booking means you and any added drivers agree to the trip rules: only approved drivers, no smoking, the same
            fuel back, and charges after the trip, up to {TOLL_WINDOW_DAYS} days later for tolls and tickets. The full trip agreement is on your trip page.
          </p>
        </aside>
      </Container>

      <div className="fixed inset-x-0 bottom-0 z-40 flex flex-col gap-2 rounded-t-[26px] bg-white px-4 pt-3 pb-[calc(16px+env(safe-area-inset-bottom))] lg:hidden">
        {payButton}
        {!guestBooked && (
          <span className="text-center text-xs leading-snug text-slate">
            {vehicle.instant_book
              ? lender
                ? `You pay with ${PAID_WITH_LABEL[lender]} now.`
                : "You're charged now."
              : `Held now, charged only if ${hostName} accepts.`}
          </span>
        )}
      </div>
    </div>
  );
}

function Breakdown({
  pricing,
  plan,
  deliveryLabel,
}: {
  pricing: PricingResult;
  plan: ProtectionPlan | null;
  deliveryLabel: string;
}) {
  const rows = [
    {
      label: pricing.ratesVary
        ? `${pluralize(pricing.days, "day")}, avg ${formatPrice(pricing.dailyRateCents)}`
        : `${pluralize(pricing.days, "day")} × ${formatPrice(pricing.dailyRateCents)}`,
      value: pricing.baseCents,
    },
    pricing.boostCents > 0 && {
      label: `Last-minute price, ${pricing.boostPct}%`,
      value: pricing.boostCents,
    },
    pricing.lengthDiscountCents > 0 && {
      label: `Trip savings, ${pricing.lengthDiscountLabel}`,
      value: -pricing.lengthDiscountCents,
    },
    pricing.savingsCents > 0 && {
      label: `Pay now, ${Math.round(NON_REFUNDABLE_DISCOUNT * 100)}% off`,
      value: -pricing.savingsCents,
    },
  ].filter((r) => r !== false);

  return (
    <div className="figures flex flex-col gap-2.5">
      <div className="flex h-3.5 gap-[3px] overflow-hidden rounded-[7px]" aria-hidden>
        <span className="bg-ink" style={{ flex: pricing.rentalCents }} />
        {pricing.extrasCents > 0 && <span className="bg-butter" style={{ flex: pricing.extrasCents }} />}
        {pricing.deliveryCents > 0 && <span className="bg-mint" style={{ flex: pricing.deliveryCents }} />}
        {pricing.youngDriverCents > 0 && <span className="bg-peach" style={{ flex: pricing.youngDriverCents }} />}
        {pricing.protectionCostCents > 0 && <span className="bg-lilac" style={{ flex: pricing.protectionCostCents }} />}
        <span className="bg-sky" style={{ flex: pricing.taxCents }} />
      </div>
      {rows.map((r) => (
        <Line key={r.label} swatch="bg-ink" label={r.label} value={r.value} />
      ))}
      {pricing.peakDays > 0 && (
        <p className="text-[13px] text-slate">Peak & holiday pricing applies to {pricing.peakDays === pricing.days ? "all" : "some"} days</p>
      )}
      {pricing.extras.map((e) => (
        <Line
          key={e.id}
          swatch="bg-butter"
          label={`${e.name}${e.quantity > 1 ? ` × ${e.quantity}` : ""}`}
          value={e.total_cents}
        />
      ))}
      {pricing.deliveryCents > 0 && <Line swatch="bg-mint" label={deliveryLabel} value={pricing.deliveryCents} />}
      {pricing.youngDriverCents > 0 && (
        <Line swatch="bg-peach" label="Young driver fee" value={pricing.youngDriverCents} />
      )}
      <Line
        swatch="bg-lilac"
        label={plan ? `${PROTECTION_PLAN_NAMES[plan]} protection` : "No protection"}
        value={pricing.protectionCostCents}
      />
      {pricing.promoCents > 0 && (
        <Line swatch="bg-mint" label={`Promo ${pricing.promoCode}`} value={-pricing.promoCents} />
      )}
      <Line swatch="bg-sky" label="Tax, 10.9%" value={pricing.taxCents} />
      <Divider className="mt-1" />
      <div className="flex items-baseline justify-between">
        <span className="text-[17px] font-bold">Total</span>
        <span className="font-display text-[36px] font-extrabold tracking-[-0.02em]">
          {formatCurrency(pricing.totalCents)}
        </span>
      </div>
    </div>
  );
}

function Line({ swatch, label, value }: { swatch: string; label: string; value: number }) {
  return (
    <div className="flex justify-between gap-3 text-[15px]">
      <span className="flex items-center gap-2">
        <span className={cn("size-2.5 shrink-0 rounded-[3px]", swatch)} />
        {label}
      </span>
      <span>{value < 0 ? `−${formatCurrency(-value)}` : formatCurrency(value)}</span>
    </div>
  );
}
