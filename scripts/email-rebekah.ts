/**
 * Sends a booking confirmation email to Rebekah Castillo and a copy to sudipid@gmail.com.
 *
 * Run from project root:
 *   PATH="/Users/sudipbiswas/.nvm/versions/node/v20.20.2/bin:$PATH" npx tsx scripts/email-rebekah.ts
 */

import * as dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

const TRIP_ID = "4f4d9ebe-4c49-4537-b307-33c6d6532996";
const TRIP_FROM = "2026-12-21";
const TRIP_UNTIL = "2026-12-28";
const TOTAL = "$321.68";
const VEHICLE = "2023 Hyundai Santa Fe";
const CC = "sudipid@gmail.com";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const RESEND_KEY = process.env.RESEND_API_KEY!;
const SITE_URL = "https://cascadecarrental.com";

function fmt(d: string) {
  return new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

function html(guestName: string, confirmUrl: string | null) {
  const ctaHtml = confirmUrl
    ? `<p style="margin:28px 0 8px"><a href="${confirmUrl}" style="background:#111;color:#fff;padding:14px 22px;border-radius:14px;text-decoration:none;font-weight:700;display:inline-block">View your booking</a></p>`
    : "";
  return `<!doctype html><html><body style="margin:0;background:#f3f4f6;font-family:Geist,system-ui,sans-serif;color:#111">
<div style="max-width:520px;margin:0 auto;padding:32px 20px">
<p style="font-weight:800;font-size:20px;margin:0 0 24px">Cascade</p>
<div style="background:#fff;border-radius:24px;padding:28px">
<h1 style="font-size:24px;line-height:1.2;margin:0 0 16px">Your Cascade booking is confirmed</h1>
<p style="font-size:16px;line-height:1.5;margin:0 0 10px">Hi ${guestName} — your booking for the ${VEHICLE} is confirmed and your payment has been processed.</p>
<p style="font-size:16px;line-height:1.5;margin:0 0 10px"><strong>Pick-up:</strong> ${fmt(TRIP_FROM)} at 10:00 AM</p>
<p style="font-size:16px;line-height:1.5;margin:0 0 10px"><strong>Return:</strong> ${fmt(TRIP_UNTIL)} at 10:00 AM</p>
<p style="font-size:16px;line-height:1.5;margin:0 0 10px"><strong>Total charged:</strong> ${TOTAL}</p>
${ctaHtml}
<p style="font-size:14px;color:#4a4d55;margin:20px 0 0">Questions? Reply to this email or reach us at <a href="mailto:support@cascadecarrental.com">support@cascadecarrental.com</a>.</p>
</div>
<p style="font-size:13px;color:#4a4d55;margin:20px 4px">Car rental in Seattle. You're getting this because of a trip on Cascade.</p>
</div></body></html>`;
}

async function sendResend(to: string, subject: string, htmlBody: string, textBody: string) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: "Cascade <trips@cascadecarrental.com>",
      to,
      subject,
      html: htmlBody,
      text: textBody,
    }),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Resend failed (${res.status}): ${err}`);
  }
  return res.json();
}

/** REST helper — bypasses supabase-js to avoid the Node 20 WebSocket issue. */
async function supabaseGet(table: string, params: Record<string, string>) {
  const url = new URL(`${SUPABASE_URL}/rest/v1/${table}`);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  const res = await fetch(url.toString(), {
    headers: { "apikey": SERVICE_KEY, "Authorization": `Bearer ${SERVICE_KEY}` },
  });
  if (!res.ok) throw new Error(`Supabase GET ${table} failed (${res.status}): ${await res.text()}`);
  return res.json();
}

/** Supabase Auth admin GET user by ID via the GoTrue REST API. */
async function getAuthUser(userId: string) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${userId}`, {
    headers: { "apikey": SERVICE_KEY, "Authorization": `Bearer ${SERVICE_KEY}` },
  });
  if (!res.ok) throw new Error(`Auth GET user failed (${res.status}): ${await res.text()}`);
  return res.json() as Promise<{ email?: string; user_metadata?: { email?: string } }>;
}

/** Generate a magic link via GoTrue REST API. */
async function generateMagicLink(email: string) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/admin/generate_link`, {
    method: "POST",
    headers: { "apikey": SERVICE_KEY, "Authorization": `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ type: "magiclink", email }),
  });
  if (!res.ok) throw new Error(`generateLink failed (${res.status}): ${await res.text()}`);
  return res.json() as Promise<{ properties?: { hashed_token?: string } }>;
}

async function run() {
  if (!RESEND_KEY) {
    console.error("RESEND_API_KEY not set in .env.local");
    process.exit(1);
  }

  // 1. Get Rebekah's guest_id from the trip row.
  const trips = await supabaseGet("trips", { id: `eq.${TRIP_ID}`, select: "guest_id" }) as { guest_id: string }[];
  if (!trips?.[0]?.guest_id) {
    console.error("Trip not found:", TRIP_ID);
    process.exit(1);
  }
  const guestId = trips[0].guest_id;

  // 2. Get her email from auth.
  const authUser = await getAuthUser(guestId);
  const guestEmail = authUser?.email ?? authUser?.user_metadata?.email ?? null;

  console.log("Guest ID:", guestId);
  console.log("Guest email:", guestEmail ?? "(anonymous — no email on file)");

  // 3. Generate a magic link so she can access her trip page.
  let confirmUrl: string | null = null;
  if (guestEmail) {
    try {
      const linkData = await generateMagicLink(guestEmail);
      const tokenHash = linkData?.properties?.hashed_token;
      if (tokenHash) {
        const nextEncoded = encodeURIComponent(`/trips/${TRIP_ID}?booked=1`);
        confirmUrl = `${SITE_URL}/confirm?token_hash=${encodeURIComponent(tokenHash)}&next=${nextEncoded}&email=${encodeURIComponent(guestEmail)}`;
      }
    } catch (e) {
      console.warn("Magic link generation failed — sending email without CTA button:", e);
    }
  }

  const subject = `Your Cascade booking is confirmed — ${VEHICLE}`;
  const guestName = "Rebekah";

  const textBody = [
    `Hi ${guestName} — your booking for the ${VEHICLE} is confirmed and your payment has been processed.`,
    `Pick-up: ${fmt(TRIP_FROM)} at 10:00 AM`,
    `Return: ${fmt(TRIP_UNTIL)} at 10:00 AM`,
    `Total charged: ${TOTAL}`,
    ...(confirmUrl ? [`View your booking: ${confirmUrl}`] : []),
    "",
    "Questions? Reply to this email or reach us at support@cascadecarrental.com.",
  ].join("\n");

  const htmlBody = html(guestName, confirmUrl);

  // 3. Send to Rebekah (if we have her email).
  if (guestEmail) {
    const result = await sendResend(guestEmail, subject, htmlBody, textBody);
    console.log(`✓ Confirmation sent to ${guestEmail} (Resend ID: ${result.id})`);
  } else {
    console.warn("No email found for guest — skipping guest email.");
  }

  // 4. Send copy to Sudip.
  const ccSubject = `[Copy] ${subject}`;
  const ccText = `[Admin copy — sent${guestEmail ? ` to ${guestEmail}` : " (no guest email on file)"}]\n\n${textBody}`;
  const ccHtml = `<p style="font-family:sans-serif;font-size:13px;color:#666;padding:12px;background:#f3f4f6;border-radius:8px;margin-bottom:16px"><strong>Admin copy</strong>${guestEmail ? ` — also sent to ${guestEmail}` : " — no guest email on file"}</p>${htmlBody}`;
  const ccResult = await sendResend(CC, ccSubject, ccHtml, ccText);
  console.log(`✓ Copy sent to ${CC} (Resend ID: ${ccResult.id})`);
}

run().catch((err) => {
  console.error("Unhandled error:", err);
  process.exit(1);
});
