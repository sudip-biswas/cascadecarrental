/**
 * Brief 53 — Part 3 (read-only)
 * List every host profile that is NOT one of the owner's three known fleet profiles.
 * Run after remediate-probe-11646.ts so the prober is already suspended.
 *
 * Run from project root:
 *   PATH="/Users/sudipbiswas/.nvm/versions/node/v20.20.2/bin:$PATH" npx tsx scripts/baseline-hosts.ts
 */

import * as dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

/** Fleet host emails — the platform owner's accounts. */
const FLEET_EMAILS = [
  "sudipid@gmail.com",
  "sudip@cascadecarrental.com",
  "sudip@creativelens.ai",
];

const SB  = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;

async function listUsers(page: number) {
  const r = await fetch(`${SB}/auth/v1/admin/users?page=${page}&per_page=1000`, {
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}` },
  });
  if (!r.ok) throw new Error(`Auth users list failed (${r.status}): ${await r.text()}`);
  const json = await r.json();
  return (json.users ?? []) as { id: string; email?: string }[];
}

async function get(table: string, params: Record<string, string>) {
  const u = new URL(`${SB}/rest/v1/${table}`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const r = await fetch(u.toString(), { headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } });
  if (!r.ok) throw new Error(`GET ${table} failed (${r.status}): ${await r.text()}`);
  return r.json();
}

async function main() {
  // --- Walk auth users to build email → id map ---
  const emailToId = new Map<string, string>();
  for (let page = 1; page <= 20; page++) {
    const users = await listUsers(page);
    for (const u of users) {
      if (u.email) emailToId.set(u.email.toLowerCase(), u.id);
    }
    if (users.length < 1000) break;
  }

  const fleetIds = new Set(FLEET_EMAILS.map((e) => emailToId.get(e.toLowerCase())).filter(Boolean) as string[]);
  console.log("Fleet IDs found:", [...fleetIds].length, "of", FLEET_EMAILS.length, "expected");
  for (const e of FLEET_EMAILS) {
    const id = emailToId.get(e.toLowerCase());
    console.log(`  ${e} → ${id ?? "NOT FOUND"}`);
  }

  // --- Load all host profiles ---
  const profiles = await get("profiles", {
    is_host: "eq.true",
    select:  "id,full_name,suspended_at,created_at",
    order:   "created_at.asc",
  });

  const nonFleet = (profiles as { id: string; full_name: string | null; suspended_at: string | null; created_at: string }[])
    .filter((p) => !fleetIds.has(p.id));

  console.log(`\nHost profiles total: ${profiles.length}`);
  console.log(`Non-fleet hosts:     ${nonFleet.length}`);

  if (!nonFleet.length) {
    console.log("✓ No unexpected hosts — fleet only.");
    return;
  }

  // Build reverse map id → email
  const idToEmail = new Map([...emailToId].map(([e, id]) => [id, e]));

  for (const p of nonFleet) {
    const email = idToEmail.get(p.id) ?? "(no email)";
    const vehicles = await get("vehicles", { host_id: `eq.${p.id}`, select: "id,status,approved_at,year,make,model" });
    console.log(`\n  ${p.full_name ?? "(no name)"} · ${email} · joined ${p.created_at.slice(0, 10)}`);
    console.log(`  id: ${p.id}`);
    if (p.suspended_at) console.log(`  SUSPENDED since ${p.suspended_at.slice(0, 10)}`);
    for (const v of vehicles as { id: string; status: string; approved_at: string | null; year: number; make: string; model: string }[]) {
      console.log(`    ${v.year} ${v.make} ${v.model} · status=${v.status} · approved=${v.approved_at ? "yes" : "no"}`);
    }
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
