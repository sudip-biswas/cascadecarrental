/**
 * Re-send the airport pickup options message for trips whose pickup_options_sent_at
 * was incorrectly burned before eligibility was checked (Brief 31 bug).
 *
 * Affected trips:
 *   477ba2ea — Eddie Phipps
 *   77819816 — Makyah Barner
 *
 * Run from project root:
 *   PATH="/Users/sudipbiswas/.nvm/versions/node/v20.20.2/bin:$PATH" npx tsx scripts/resend-airport-pickup-options.ts
 */

import * as dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

const TRIP_IDS = [
  "477ba2ea-802d-4735-9948-e8bc20615280", // Eddie Phipps
  "77819816-fc99-4da5-abbb-b261773f438a", // Makyah Barner
];

const AIRPORT_PICKUP_OPTIONS_BODY =
  "Hi, thanks for booking our car.\n" +
  "Below are the airport delivery parking options we offer. These are determined based on convenience, parking cost efficiency and guest feedback.\n" +
  "The first choice with a shuttle from the Airport Terminal is the SeaTac Double Tree hotel. We have a contract with them. The address is 18740 International Blvd, Seattle, WA 98188. It is a 10 minutes walk from the Airport Terminals but they also offer a free shuttle.\n" +
  "Similar option is Country Inn & Suites by Radisson at SeaTac. The address is 3100 S 192nd St, Seattle, WA 98188. It's a 15 minutes walk from the airport. After hours is ok.\n" +
  "The next free parking option is the Tukwila light rail station. It's one stop from the airport light rail. From the Airport terminal, follow signs for ground transportation and you will see signs for Light rail once you cross the skybridge and enter parking garage.\n" +
  "Next free parking options is the YMCA parking lot, it's a quick Uber/bus ride from the airport gates. The address is\n" +
  "3595 S 188th St, SeaTac, WA 98188.\n" +
  "There are also other nearby hotel parking lots with free shuttles from the Terminal. Examples are: Crowne Plaza, Comfort Inn, SureStay, Red Roof Inn etc..\n" +
  "Thank you and let me know if you have any questions.";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;

type JsonObj = Record<string, unknown>;

async function sb(
  method: "GET" | "PATCH" | "POST",
  table: string,
  params?: URLSearchParams | Record<string, string>,
  body?: object,
): Promise<JsonObj[]> {
  const url = new URL(`${SUPABASE_URL}/rest/v1/${table}`);
  if (params instanceof URLSearchParams) {
    params.forEach((v, k) => url.searchParams.append(k, v));
  } else if (params) {
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  }
  const res = await fetch(url.toString(), {
    method,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
      Prefer: method === "PATCH" ? "return=minimal" : "return=representation",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Supabase ${method} ${table} (${res.status}): ${text}`);
  }
  if (method === "PATCH") return [];
  return res.json() as Promise<JsonObj[]>;
}

async function main() {
  for (const tripId of TRIP_IDS) {
    console.log(`\n--- Processing trip ${tripId} ---`);

    // 1. Load the trip
    const trips = await sb("GET", "trips", {
      id: `eq.${tripId}`,
      select: "id,host_id,guest_id,status,payment_status,pickup_options_sent_at",
    });
    if (!trips.length) {
      console.error("  trip not found — skipping");
      continue;
    }
    const trip = trips[0];
    console.log("  status:", trip.status, "| payment_status:", trip.payment_status);
    console.log("  pickup_options_sent_at:", trip.pickup_options_sent_at);

    if (trip.status !== "approved" && trip.status !== "active") {
      console.log("  trip is not approved/active — skipping");
      continue;
    }

    // 2. Find or create conversation
    const convParams = new URLSearchParams();
    convParams.set("guest_id", `eq.${trip.guest_id}`);
    convParams.set("host_id", `eq.${trip.host_id}`);
    convParams.set("trip_id", `eq.${tripId}`);
    convParams.set("select", "id");
    const convs = await sb("GET", "conversations", convParams);
    let conversationId: string;
    if (convs.length) {
      conversationId = convs[0].id as string;
      console.log("  found conversation:", conversationId);
    } else {
      const created = await sb("POST", "conversations", undefined, {
        guest_id: trip.guest_id,
        host_id: trip.host_id,
        trip_id: tripId,
      });
      conversationId = created[0].id as string;
      console.log("  created conversation:", conversationId);
    }

    // 3. Insert the message (from host)
    await sb("POST", "messages", undefined, {
      conversation_id: conversationId,
      sender_id: trip.host_id,
      body: AIRPORT_PICKUP_OPTIONS_BODY,
    });
    console.log("  message inserted");

    // 4. Clear the burned claim (null it out) so the fix can re-stamp it
    //    — actually we just stamp it now since the message was sent.
    await sb("PATCH", "trips", { id: `eq.${tripId}` }, {
      pickup_options_sent_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    console.log("  pickup_options_sent_at updated");

    console.log(`  ✓ Done for trip ${tripId}`);
  }

  console.log("\nAll done.");
}

main().catch((err) => {
  console.error("Unhandled error:", err);
  process.exit(1);
});
