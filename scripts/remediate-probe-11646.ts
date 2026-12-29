/**
 * Brief 53 — Part 1 + 1b
 * Unlist probe vehicle "QA Probe11646" and suspend its host account.
 *
 * Run from project root:
 *   PATH="/Users/sudipbiswas/.nvm/versions/node/v20.20.2/bin:$PATH" npx tsx scripts/remediate-probe-11646.ts
 */

import * as dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

const PROBE_VEHICLE_ID  = "8263eebd-29aa-478a-9229-c1192ce0b89d";
const PROBE_PROFILE_ID  = "0d06c6d7-ba04-49e7-a4d2-ca515eb9e597";

const SB  = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;

async function get(table: string, params: Record<string, string>) {
  const u = new URL(`${SB}/rest/v1/${table}`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const r = await fetch(u.toString(), { headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } });
  if (!r.ok) throw new Error(`GET ${table} failed (${r.status}): ${await r.text()}`);
  return r.json();
}

async function patch(table: string, params: Record<string, string>, body: object) {
  const u = new URL(`${SB}/rest/v1/${table}`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const r = await fetch(u.toString(), {
    method: "PATCH",
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", Prefer: "return=representation" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`PATCH ${table} failed (${r.status}): ${await r.text()}`);
  return r.json();
}

async function main() {
  const now = new Date().toISOString();

  // --- Verify probe vehicle ---
  const vehicles = await get("vehicles", { id: `eq.${PROBE_VEHICLE_ID}`, select: "id,status,host_id,year,make,model" });
  if (!vehicles.length) { console.error("Probe vehicle not found — check the ID"); process.exit(1); }
  const v = vehicles[0];
  console.log(`Probe vehicle: ${v.year} ${v.make} ${v.model} (${v.id})`);
  console.log(`  current status: ${v.status}`);
  console.log(`  host_id:        ${v.host_id}`);

  if (v.host_id !== PROBE_PROFILE_ID) {
    console.warn("⚠ host_id does not match PROBE_PROFILE_ID — double-check the constants before proceeding.");
  }

  // --- Verify prober profile ---
  const profiles = await get("profiles", { id: `eq.${PROBE_PROFILE_ID}`, select: "id,full_name,suspended_at,is_host" });
  if (!profiles.length) { console.error("Probe profile not found — check the ID"); process.exit(1); }
  const p = profiles[0];
  console.log(`Prober profile: ${p.full_name ?? "(no name)"} (${p.id})`);
  console.log(`  is_host:        ${p.is_host}`);
  console.log(`  suspended_at:   ${p.suspended_at ?? "null"}`);

  // --- Part 1: Unlist probe vehicle ---
  if (v.status === "unlisted") {
    console.log("\n✓ Probe vehicle is already unlisted — skipping.");
  } else {
    const updated = await patch("vehicles", { id: `eq.${PROBE_VEHICLE_ID}` }, { status: "unlisted", updated_at: now });
    console.log(`\n✓ Probe vehicle unlisted (was: ${v.status}).`);
    console.log("  New row:", JSON.stringify(updated?.[0] ?? {}));
  }

  // --- Part 1b: Suspend prober profile ---
  if (p.suspended_at) {
    console.log("✓ Prober profile is already suspended — skipping.");
  } else {
    await patch("profiles", { id: `eq.${PROBE_PROFILE_ID}` }, { suspended_at: now, updated_at: now });
    console.log("✓ Prober profile suspended.");
  }

  // --- Also suspend any other listed vehicles this host owns ---
  const allVehicles = await get("vehicles", {
    host_id: `eq.${PROBE_PROFILE_ID}`,
    status:  `neq.suspended`,
    select:  "id,status,year,make,model",
  });
  const toSuspend = allVehicles.filter((vv: { id: string; status: string }) => vv.id !== PROBE_VEHICLE_ID);
  if (toSuspend.length) {
    for (const vv of toSuspend) {
      await patch("vehicles", { id: `eq.${vv.id}` }, { status: "suspended", updated_at: now });
      console.log(`✓ Additional vehicle suspended: ${vv.year} ${vv.make} ${vv.model} (${vv.id})`);
    }
  } else {
    console.log("✓ No other active vehicles for this host.");
  }

  console.log("\nDone. Run the baseline sweep to verify no other non-fleet hosts remain.");
}

main().catch((err) => { console.error(err); process.exit(1); });
