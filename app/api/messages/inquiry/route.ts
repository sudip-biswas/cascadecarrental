import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendEmail } from "@/lib/email";

const schema = z.union([
  // Pre-booking inquiry: ?host=
  z.object({
    type: z.literal("host"),
    hostId: z.string().uuid(),
    name: z.string().trim().min(1).max(200),
    email: z.string().email(),
    message: z.string().trim().min(1).max(2000),
  }),
  // Post-booking trip message via access_token (signed-out guest)
  z.object({
    type: z.literal("trip"),
    tripId: z.string().uuid(),
    accessToken: z.string().uuid(),
    message: z.string().trim().min(1).max(2000),
  }),
]);

function fail(error: string, status: number) {
  return NextResponse.json({ error }, { status });
}

const origin = process.env.NEXT_PUBLIC_SITE_URL ?? "https://cascadecarrental.com";

/**
 * Creates a conversation thread on behalf of a signed-out user.
 * - type="host": pre-booking inquiry; creates/finds a guest account via email, starts thread,
 *   emails the guest a magic link to continue the conversation.
 * - type="trip": post-booking message; verifies the trip's access_token to identify the guest.
 */
export async function POST(req: Request) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail("Invalid request.", 400);

  const admin = createAdminClient();

  if (parsed.data.type === "host") {
    const { hostId, name, email, message } = parsed.data;

    // Verify the host exists.
    const { data: host } = await admin.from("profiles").select("id, full_name, is_host").eq("id", hostId).maybeSingle();
    if (!host?.is_host) return fail("Host not found.", 404);

    // Create or find the guest account.
    let guestId: string;
    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
      user_metadata: { full_name: name },
    });
    if (createErr) {
      const alreadyExists = createErr.status === 422 || /already (registered|exists)/i.test(createErr.message);
      if (!alreadyExists) return fail("Could not send message. Try again.", 500);
      const { data: list } = await admin.auth.admin.listUsers({ perPage: 1000 });
      const existing = list?.users?.find((u) => u.email?.toLowerCase() === email.toLowerCase());
      if (!existing) return fail("Could not send message. Try again.", 500);
      guestId = existing.id;
    } else {
      guestId = created.user.id;
      // Seed profile.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (admin.from("profiles") as any).upsert(
        { id: guestId, full_name: name, created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
        { onConflict: "id" }
      );
    }

    // Find or create conversation.
    const { data: existing } = await admin
      .from("conversations")
      .select("id")
      .eq("guest_id", guestId)
      .eq("host_id", hostId)
      .is("trip_id", null)
      .maybeSingle();

    let convId: string;
    if (existing) {
      convId = existing.id;
    } else {
      const { data: created } = await admin
        .from("conversations")
        .insert({ guest_id: guestId, host_id: hostId, trip_id: null })
        .select("id")
        .single();
      if (!created) return fail("Could not start conversation. Try again.", 500);
      convId = created.id;
    }

    // Insert the message using admin (bypasses RLS since user has no session).
    const { error: msgErr } = await admin
      .from("messages")
      .insert({ conversation_id: convId, sender_id: guestId, body: message, photos: [] });
    if (msgErr) return fail("Message not sent. Try again.", 500);

    // Email the guest a magic link to continue the conversation.
    try {
      const { data: linkData } = await admin.auth.admin.generateLink({ type: "magiclink", email });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const tokenHash = (linkData as any)?.properties?.hashed_token as string | undefined;
      if (tokenHash) {
        const next = encodeURIComponent(`/messages/${convId}`);
        const magicUrl = `${origin}/confirm?token_hash=${encodeURIComponent(tokenHash)}&next=${next}&email=${encodeURIComponent(email)}`;
        await sendEmail({
          to: email,
          subject: `Your message to ${host.full_name || "the host"}`,
          lines: [
            "Your message has been sent.",
            "Tap the button below to sign in and see the full conversation.",
          ],
          action: { label: "Open conversation", href: magicUrl },
        });
      }
    } catch {
      // Email failure is non-fatal — the message was still sent.
    }

    return NextResponse.json({ ok: true, conversationId: convId });
  }

  // type === "trip": post-booking message via access_token
  const { tripId, accessToken, message } = parsed.data;

  const { data: trip } = await admin
    .from("trips")
    .select("guest_id, host_id")
    .eq("id", tripId)
    .eq("access_token", accessToken)
    .maybeSingle();
  if (!trip) return fail("Invalid or expired link.", 403);

  // Find or create the conversation for this trip.
  const { data: existing } = await admin
    .from("conversations")
    .select("id")
    .eq("guest_id", trip.guest_id)
    .eq("host_id", trip.host_id)
    .eq("trip_id", tripId)
    .maybeSingle();

  let convId: string;
  if (existing) {
    convId = existing.id;
  } else {
    const { data: created } = await admin
      .from("conversations")
      .insert({ guest_id: trip.guest_id, host_id: trip.host_id, trip_id: tripId })
      .select("id")
      .single();
    if (!created) return fail("Could not start conversation. Try again.", 500);
    convId = created.id;
  }

  const { error: msgErr } = await admin
    .from("messages")
    .insert({ conversation_id: convId, sender_id: trip.guest_id, body: message, photos: [] });
  if (msgErr) return fail("Message not sent. Try again.", 500);

  // Email the guest a magic link to view the thread.
  try {
    const { data: authUser } = await admin.auth.admin.getUserById(trip.guest_id);
    const guestEmail = authUser?.user?.email;
    if (guestEmail) {
      const { data: linkData } = await admin.auth.admin.generateLink({ type: "magiclink", email: guestEmail });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const tokenHash = (linkData as any)?.properties?.hashed_token as string | undefined;
      if (tokenHash) {
        const next = encodeURIComponent(`/messages/${convId}`);
        const magicUrl = `${origin}/confirm?token_hash=${encodeURIComponent(tokenHash)}&next=${next}&email=${encodeURIComponent(guestEmail)}`;
        await sendEmail({
          to: guestEmail,
          subject: "Your message was sent",
          lines: [
            "Your message has been sent to the host.",
            "Tap the button below to sign in and see the full conversation.",
          ],
          action: { label: "Open conversation", href: magicUrl },
        });
      }
    }
  } catch {
    // Non-fatal.
  }

  return NextResponse.json({ ok: true, conversationId: convId });
}
