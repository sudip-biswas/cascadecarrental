/**
 * Step 0: Count deposit statuses on recent trips (last 30 days, with a deposit, active/completed).
 * Run from project root:
 *   PATH="/Users/sudipbiswas/.nvm/versions/node/v20.20.2/bin:$PATH" npx tsx scripts/deposit-status-counts.ts
 */
import * as dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;

async function count(params: URLSearchParams): Promise<string> {
  const url = new URL(`${SUPABASE_URL}/rest/v1/trips`);
  params.forEach((v, k) => url.searchParams.append(k, v));
  const res = await fetch(url.toString(), {
    headers: {
      apikey: KEY,
      Authorization: `Bearer ${KEY}`,
      Prefer: "count=exact",
      "Range-Unit": "items",
    },
  });
  const range = res.headers.get("content-range");
  return range?.split("/")[1] ?? "?";
}

async function main() {
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const statuses = ["none", "held", "released", "captured", "failed"] as const;

  console.log("deposit_status counts (last 30 days, deposit > 0, status in approved/active/completed):\n");
  for (const ds of statuses) {
    const p = new URLSearchParams();
    p.append("deposit_status", `eq.${ds}`);
    p.append("deposit_cents", "gt.0");
    p.append("created_at", `gt.${thirtyDaysAgo}`);
    p.append("status", `in.(approved,active,completed)`);
    p.append("select", "id");
    const n = await count(p);
    console.log(`  ${ds.padEnd(10)} ${n}`);
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
