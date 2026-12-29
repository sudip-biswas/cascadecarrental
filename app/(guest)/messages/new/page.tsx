import { notFound, redirect } from "next/navigation";
import { createClient, getUser } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { NO_INDEX } from "@/lib/site";
import { Container } from "@/components/kit";
import { MessageThread } from "@/components/messaging/MessageThread";
import { ThreadHeader } from "@/components/messaging/ThreadHeader";
import { toThreadTrip, type ConversationRow, type Person } from "@/components/messaging/inbox";
import { GUEST_REPLIES, HOST_REPLIES } from "@/components/messaging/replies";
import { GuestInquiryForm } from "./GuestInquiryForm";

export const instant = false;
export const metadata = { title: "New message", ...NO_INDEX };

type TripRow = NonNullable<ConversationRow["trip"]> & {
  guest_id: string;
  host_id: string;
  guest: Person | null;
  host: Person | null;
};

const TRIP_SELECT = `
  id, guest_id, host_id, starts_at, ends_at, status, payment_status, pickup_location, subtotal_cents,
  guest:profiles!guest_id(id, full_name, avatar_url),
  host:profiles!host_id(id, full_name, avatar_url),
  vehicle:vehicles(make, model, year, vehicle_images(url, is_cover, position))
`;

/**
 * Starts a conversation: `?trip=<id>` about a booking, or `?host=<id>` to ask
 * a host something before booking. Goes straight to the thread if one exists.
 *
 * Signed-out users see a simple inquiry form; no account needed to send a message.
 */
export default async function NewMessagePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { trip: tripParam, host: hostParam, access_token: tokenParam } = await searchParams;
  const tripId = typeof tripParam === "string" ? tripParam : undefined;
  const hostId = typeof hostParam === "string" ? hostParam : undefined;
  const accessToken = typeof tokenParam === "string" ? tokenParam : undefined;

  const user = await getUser();

  // ── Signed-out path ──────────────────────────────────────────────────────
  if (!user) {
    if (tripId && accessToken) {
      // Post-booking trip message via access_token.
      const admin = createAdminClient();
      const { data: trip } = await admin
        .from("trips")
        .select("guest_id, host_id, host:profiles!host_id(full_name)")
        .eq("id", tripId)
        .eq("access_token", accessToken)
        .maybeSingle();
      if (!trip) notFound();
      const hostName = (trip.host as { full_name: string } | null)?.full_name || "the host";
      return (
        <GuestInquiryForm
          type="trip"
          tripId={tripId}
          accessToken={accessToken}
          hostName={hostName}
        />
      );
    }

    if (hostId) {
      // Pre-booking inquiry: show name + email + message form.
      const admin = createAdminClient();
      const { data: host } = await admin
        .from("profiles")
        .select("id, full_name, is_host")
        .eq("id", hostId)
        .maybeSingle();
      if (!host?.is_host) notFound();
      return (
        <GuestInquiryForm
          type="host"
          hostId={hostId}
          hostName={host.full_name || "the host"}
        />
      );
    }

    // No actionable context — redirect to login.
    const here = tripId ? `/messages/new?trip=${tripId}` : `/messages/new?host=${hostId ?? ""}`;
    redirect(`/login?redirectTo=${encodeURIComponent(here)}`);
  }

  // ── Signed-in path ───────────────────────────────────────────────────────
  const supabase = await createClient();
  const { data: profile } = await supabase.from("profiles").select("phone").eq("id", user.id).maybeSingle();
  const needsPhone = !profile?.phone;

  if (tripId) {
    const { data } = await supabase.from("trips").select(TRIP_SELECT).eq("id", tripId).maybeSingle();
    const trip = data as unknown as TripRow | null;
    if (!trip) notFound();

    const role = trip.guest_id === user.id ? "guest" : "host";
    const basePath = role === "guest" ? "/messages" : "/host/inbox";
    const { data: existing } = await supabase
      .from("conversations")
      .select("id")
      .eq("trip_id", trip.id)
      .eq("guest_id", trip.guest_id)
      .eq("host_id", trip.host_id)
      .maybeSingle();
    if (existing) redirect(`${basePath}/${existing.id}`);

    const other = (role === "guest" ? trip.host : trip.guest) ?? { id: "", full_name: "Someone", avatar_url: null };
    return (
      <Composer
        otherName={other.full_name}
        basePath={basePath}
        userId={user.id}
        start={{ tripId: trip.id }}
        quickReplies={role === "guest" ? GUEST_REPLIES : HOST_REPLIES}
        capturePhone={role === "guest" ? needsPhone : false}
        header={
          <ThreadHeader otherName={other.full_name} trip={toThreadTrip(trip)} viewer={role} backHref={basePath} />
        }
      />
    );
  }

  if (!hostId || hostId === user.id) notFound();
  const { data: host } = await supabase.from("profiles").select("id, full_name, is_host").eq("id", hostId).maybeSingle();
  if (!host?.is_host) notFound();

  const { data: existing } = await supabase
    .from("conversations")
    .select("id")
    .eq("guest_id", user.id)
    .eq("host_id", host.id)
    .is("trip_id", null)
    .maybeSingle();
  if (existing) redirect(`/messages/${existing.id}`);

  return (
    <Composer
      otherName={host.full_name || "the host"}
      basePath="/messages"
      userId={user.id}
      start={{ recipientId: host.id }}
      capturePhone={needsPhone}
      header={<ThreadHeader otherName={host.full_name || "Host"} trip={null} viewer="guest" backHref="/messages" />}
    />
  );
}

function Composer({
  otherName,
  basePath,
  userId,
  start,
  quickReplies,
  capturePhone,
  header,
}: {
  otherName: string;
  basePath: string;
  userId: string;
  start: { tripId?: string; recipientId?: string };
  quickReplies?: string[];
  capturePhone?: boolean;
  header: React.ReactNode;
}) {
  return (
    <Container className="max-w-[880px] px-0 sm:px-0 md:px-6 md:py-6">
      <div className="flex md:h-[calc(100dvh-118px)] md:min-h-[480px]">
        <MessageThread
          conversationId={null}
          initialMessages={[]}
          currentUserId={userId}
          otherName={otherName}
          start={start}
          basePath={basePath}
          quickReplies={quickReplies}
          capturePhone={capturePhone}
          header={header}
          className="h-[calc(100dvh-70px)] rounded-none md:h-auto md:rounded-[28px]"
        />
      </div>
    </Container>
  );
}
