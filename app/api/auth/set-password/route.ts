import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";

const schema = z.object({
  tripId: z.string().uuid(),
  accessToken: z.string().uuid(),
  email: z.string().email(),
  password: z.string().min(8),
});

function fail(error: string, status: number) {
  return NextResponse.json({ error }, { status });
}

/**
 * Lets a guest-created account (email or anonymous) save a password after booking.
 * Verifies the trip's access_token to identify the user without requiring a session.
 */
export async function POST(req: Request) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail("email, password, tripId and accessToken are required.", 400);
  const { tripId, accessToken, email, password } = parsed.data;

  const admin = createAdminClient();

  // Verify the access_token matches the trip to identify the guest.
  const { data: trip } = await admin
    .from("trips")
    .select("guest_id")
    .eq("id", tripId)
    .eq("access_token", accessToken)
    .maybeSingle();
  if (!trip) return fail("Invalid or expired link.", 403);

  const userId = trip.guest_id;

  // Update the user's email (in case they were anonymous) and set their password.
  const { error } = await admin.auth.admin.updateUserById(userId, { email, password });
  if (error) {
    // "Email already in use" means the email belongs to a different account.
    if (/already (in use|taken|registered)/i.test(error.message) || error.status === 422) {
      return fail("That email is already linked to another account. Try a different email or sign in instead.", 422);
    }
    return fail("Couldn't save. Try again.", 500);
  }

  // Update the profile email if it was blank (anonymous accounts).
  await admin.from("profiles").update({ updated_at: new Date().toISOString() }).eq("id", userId);

  return NextResponse.json({ ok: true });
}
