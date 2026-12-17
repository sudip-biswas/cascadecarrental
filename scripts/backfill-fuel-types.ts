/**
 * Backfill fuel_type for listed vehicles whose stored value differs from the
 * NHTSA VIN decode (the same source the listing wizard uses).
 *
 * What it does:
 *   1. Fetches every listed vehicle with a VIN and its current fuel_type.
 *   2. Decodes each VIN via NHTSA, applying the same mapFuelType() as the wizard.
 *   3. Reports: current distribution, vehicles without VINs, every VIN that differs.
 *   4. Writes supabase/migrations/20261216000002_hybrid_fuel_backfill.sql with
 *      explicit per-VIN UPDATE statements (idempotent, reviewable).
 *
 * Run from project root:
 *   PATH="/Users/sudipbiswas/.nvm/versions/node/v20.20.2/bin:$PATH" npx tsx scripts/backfill-fuel-types.ts
 */

import * as dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

import * as fs from "fs";
import * as path from "path";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;

if (!SUPABASE_URL || !SERVICE_KEY) {
  console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env.local");
  process.exit(1);
}

/**
 * Extended fuel type mapping for the backfill script.
 *
 * The listing wizard's mapFuelType() checks only "Fuel Type - Primary", which
 * is "Gasoline" for all standard HEVs (Niro HEV, Prius, CT 200h, etc.) — the
 * electric motor is considered secondary. This extended version also reads:
 *   - "Fuel Type - Secondary" (Electric for HEVs/PHEVs)
 *   - "Electrification Level" (Strong HEV, PHEV, BEV)
 *
 * Production mapFuelType() behavior is preserved as the first check so PHEVs
 * that do return "Gasoline/Electric" as primary still map correctly.
 */
function mapFuelTypeFull(primary: string, secondary: string, electLevel: string): string {
  const p = primary.toLowerCase();
  const s = secondary.toLowerCase();
  const e = electLevel.toLowerCase();

  // Wizard logic (primary field): covers PHEVs that NHTSA labels "Gasoline/Electric"
  if (p.includes("electric") && p.includes("gas")) return "hybrid";
  if (p.includes("hybrid")) return "hybrid";
  if (p.includes("electric")) return "electric";
  if (p.includes("diesel")) return "diesel";

  // Extended: electrification level
  if (e.includes("phev") || e.includes("plug-in")) return "hybrid";
  if (e.includes("hev") || e.includes("hybrid")) return "hybrid";
  if (e.includes("bev")) return "electric";

  // Extended: secondary fuel = Electric with gasoline primary → HEV
  if (s.includes("electric")) return "hybrid";

  return "gasoline";
}

async function supabaseGet(table: string, params: Record<string, string>) {
  const url = new URL(`${SUPABASE_URL}/rest/v1/${table}`);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  const res = await fetch(url.toString(), {
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
    },
  });
  if (!res.ok) throw new Error(`Supabase GET ${table} failed (${res.status}): ${await res.text()}`);
  return res.json() as Promise<Record<string, unknown>[]>;
}

async function decodeVin(vin: string): Promise<string | null> {
  const url = `https://vpic.nhtsa.dot.gov/api/vehicles/decodevin/${vin}?format=json`;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const { Results } = (await res.json()) as { Results?: { Variable: string; Value: string | null }[] };
    const get = (v: string) => Results?.find((r) => r.Variable === v)?.Value?.trim() ?? "";
    const primary = get("Fuel Type - Primary");
    const secondary = get("Fuel Type - Secondary");
    const electLevel = get("Electrification Level");
    if (!primary) return null;
    return mapFuelTypeFull(primary, secondary, electLevel);
  } catch {
    return null;
  }
}

async function run() {
  console.log("Fetching all listed vehicles...");
  const vehicles = await supabaseGet("vehicles", {
    status: "eq.listed",
    select: "id,vin,year,make,model,fuel_type",
    order: "make.asc,model.asc,year.asc",
  });

  console.log(`Found ${vehicles.length} listed vehicles.\n`);

  // Current distribution
  const dist: Record<string, number> = {};
  for (const v of vehicles) {
    const ft = (v.fuel_type as string) ?? "null";
    dist[ft] = (dist[ft] ?? 0) + 1;
  }
  console.log("Current fuel_type distribution:");
  for (const [k, n] of Object.entries(dist).sort()) console.log(`  ${k}: ${n}`);
  console.log();

  // Split by VIN presence
  const withVin = vehicles.filter((v) => v.vin);
  const noVin = vehicles.filter((v) => !v.vin);

  if (noVin.length) {
    console.log(`Vehicles without a VIN (${noVin.length}) — skipped, stay as-is:`);
    for (const v of noVin) {
      console.log(`  ${v.year} ${v.make} ${v.model} (id: ${v.id}) — stored: ${v.fuel_type}`);
    }
    console.log();
  }

  // Decode each VIN, rate-limiting to 5 at a time
  console.log(`Decoding ${withVin.length} VINs via NHTSA (5 at a time)...`);
  type Row = { id: string; vin: string; year: unknown; make: unknown; model: unknown; stored: string; decoded: string | null };
  const rows: Row[] = [];
  for (let i = 0; i < withVin.length; i += 5) {
    const batch = withVin.slice(i, i + 5);
    const decoded = await Promise.all(batch.map((v) => decodeVin(v.vin as string)));
    for (let j = 0; j < batch.length; j++) {
      rows.push({
        id: batch[j].id as string,
        vin: batch[j].vin as string,
        year: batch[j].year,
        make: batch[j].make,
        model: batch[j].model,
        stored: batch[j].fuel_type as string,
        decoded: decoded[j],
      });
    }
    process.stdout.write(`  decoded ${Math.min(i + 5, withVin.length)}/${withVin.length}\r`);
  }
  console.log("\nDone decoding.\n");

  const differs = rows.filter((r) => r.decoded !== null && r.decoded !== r.stored);
  const noResult = rows.filter((r) => r.decoded === null);

  if (noResult.length) {
    console.log(`VINs NHTSA couldn't decode (${noResult.length}) — skipped:`);
    for (const r of noResult) console.log(`  ${r.vin}  ${r.year} ${r.make} ${r.model}`);
    console.log();
  }

  if (!differs.length) {
    console.log("No fuel type mismatches found — nothing to migrate.");
    return;
  }

  console.log(`Fuel type mismatches (${differs.length}):`);
  const byDecoded: Record<string, typeof differs> = {};
  for (const r of differs) {
    (byDecoded[r.decoded!] ??= []).push(r);
  }
  for (const [decoded, group] of Object.entries(byDecoded).sort()) {
    console.log(`\n  → will become '${decoded}' (${group.length}):`);
    for (const r of group) {
      console.log(`    ${r.vin}  ${r.year} ${r.make} ${r.model}  (was: ${r.stored})`);
    }
  }

  // Check for EVs (flag to Sudip if any)
  const evs = differs.filter((r) => r.decoded === "electric");
  if (evs.length) {
    console.log(`\n⚠️  ALERT: ${evs.length} vehicle(s) decoded as 'electric' — Sudip believed none exist. Verify:`);
    for (const r of evs) console.log(`  ${r.vin}  ${r.year} ${r.make} ${r.model}`);
  }

  // Build migration SQL
  const updatedCounts: Record<string, number> = {};
  for (const r of differs) updatedCounts[r.decoded!] = (updatedCounts[r.decoded!] ?? 0) + 1;

  const distLines = Object.entries(dist).sort().map(([k, n]) => `--   ${k}: ${n}`).join("\n");
  const updateLines = differs
    .sort((a, b) => a.decoded! < b.decoded! ? -1 : a.decoded! > b.decoded! ? 1 : 0 || a.vin.localeCompare(b.vin))
    .map((r) => `  when vin = '${r.vin}' then '${r.decoded}'  -- ${r.year} ${r.make} ${r.model} (was: ${r.stored})`)
    .join("\n");
  const vinList = differs.map((r) => `'${r.vin}'`).join(", ");

  const noVinLines = noVin.length
    ? `--\n-- Vehicles without a VIN (${noVin.length}) — left unchanged:\n` +
      noVin.map((v) => `--   ${v.year} ${v.make} ${v.model} (id: ${v.id})`).join("\n") + "\n"
    : "";

  const evNote = evs.length
    ? `--\n-- ⚠ ALERT: ${evs.length} vehicle(s) decoded as 'electric'. Sudip expected none — verify before running.\n`
    : "";

  const sql = `-- Backfill fuel_type for vehicles whose stored value differs from the NHTSA VIN decode.
-- Generated by scripts/backfill-fuel-types.ts on ${new Date().toISOString().slice(0, 10)}.
-- The decode uses the same NHTSA source (Fuel Type - Primary) and mapFuelType() as the
-- listing wizard — this is a one-time backfill for cars listed before that step ran.
--
-- Current fuel_type distribution before migration:
${distLines}
--
-- Changes: ${differs.length} vehicle(s) across ${Object.keys(updatedCounts).join(", ")}
${Object.entries(updatedCounts).sort().map(([k, n]) => `--   ${k}: ${n}`).join("\n")}
${noVinLines}${evNote}--
-- Idempotent: WHERE vin IN (...) means re-running is safe.

update public.vehicles
set
  fuel_type = case
${updateLines}
  end,
  updated_at = now()
where vin in (${vinList});
`;

  const outPath = path.resolve("supabase/migrations/20261216000002_hybrid_fuel_backfill.sql");
  fs.writeFileSync(outPath, sql, "utf8");
  console.log(`\n✓ Migration written to ${outPath}`);
}

run().catch((err) => {
  console.error("Unhandled error:", err);
  process.exit(1);
});
