import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { VIN_PATTERN } from "@/lib/listing-limits";

interface NhtsaResult {
  Variable: string;
  Value: string | null;
}

// Map NHTSA values to our schema enums.
// NHTSA's "Fuel Type - Primary" is "Gasoline" for all standard HEVs (Prius,
// Niro HEV, CT 200h, Sienna AWD…) — the electric motor is secondary. We also
// read "Fuel Type - Secondary" and "Electrification Level" to catch them.
function mapFuelType(primary: string, secondary: string, electLevel: string): string {
  const p = primary.toLowerCase();
  const s = secondary.toLowerCase();
  const e = electLevel.toLowerCase();
  // PHEVs that NHTSA labels "Gasoline/Electric" as the primary value.
  if (p.includes("electric") && p.includes("gas")) return "hybrid";
  if (p.includes("hybrid")) return "hybrid";
  if (p.includes("electric")) return "electric";
  if (p.includes("diesel")) return "diesel";
  // Electrification level catches HEVs and PHEVs with a plain "Gasoline" primary.
  if (e.includes("phev") || e.includes("plug-in")) return "hybrid";
  if (e.includes("hev") || e.includes("hybrid")) return "hybrid";
  if (e.includes("bev")) return "electric";
  // Secondary = Electric with a gasoline primary → HEV.
  if (s.includes("electric")) return "hybrid";
  return "gasoline";
}

function mapTransmission(nhtsaTx: string): string {
  return nhtsaTx.toLowerCase().includes("manual") ? "manual" : "automatic";
}

function mapVehicleType(bodyClass: string): string {
  const b = bodyClass.toLowerCase();
  if (b.includes("suv") || b.includes("sport utility")) return "suv";
  if (b.includes("pickup") || b.includes("truck")) return "truck";
  if (b.includes("van") || b.includes("minivan")) return "van";
  if (b.includes("convertible") || b.includes("coupe") || b.includes("sport")) return "sports";
  if (b.includes("luxury") || b.includes("limousine")) return "luxury";
  return "sedan";
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const vin = searchParams.get("vin")?.trim().toUpperCase();

  if (!vin || !VIN_PATTERN.test(vin)) {
    return NextResponse.json({ error: "A VIN is 17 letters and numbers" }, { status: 400 });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Log in first" }, { status: 401 });

  // RLS hides other hosts' unlisted cars, so check across everyone.
  const { data: existing } = await createAdminClient()
    .from("vehicles")
    .select("id")
    .eq("vin", vin)
    .maybeSingle();

  if (existing) {
    return NextResponse.json({ error: "A car with this VIN is already on Cascade" }, { status: 409 });
  }

  // Call NHTSA free API
  const nhtsaUrl = `https://vpic.nhtsa.dot.gov/api/vehicles/decodevin/${vin}?format=json`;
  let nhtsaRes: Response;
  try {
    nhtsaRes = await fetch(nhtsaUrl, { next: { revalidate: 86400 } });
  } catch {
    return NextResponse.json({ error: "Couldn't look up the VIN. Fill in the details yourself." }, { status: 502 });
  }

  if (!nhtsaRes.ok) {
    return NextResponse.json({ error: "Couldn't look up the VIN. Fill in the details yourself." }, { status: 502 });
  }

  const { Results } = (await nhtsaRes.json()) as { Results?: NhtsaResult[] };
  const get = (variable: string): string =>
    Results?.find((r) => r.Variable === variable)?.Value?.trim() ?? "";

  const make = get("Make");
  const model = get("Model");
  const yearStr = get("Model Year");
  const trim = get("Trim") || get("Trim Level");
  const fuelPrimary = get("Fuel Type - Primary");
  const fuelSecondary = get("Fuel Type - Secondary");
  const electLevel = get("Electrification Level");
  const txRaw = get("Transmission Style");
  const seatsRaw = get("Number of Seats");
  const bodyClass = get("Body Class");
  const doorsRaw = get("Doors");

  if (!make || !model || !yearStr) {
    return NextResponse.json({ error: "We don't recognise that VIN. Fill in the details yourself." }, { status: 422 });
  }

  return NextResponse.json({
    make: make.charAt(0).toUpperCase() + make.slice(1).toLowerCase(),
    model,
    year: parseInt(yearStr),
    trim: trim || null,
    fuelType: fuelPrimary ? mapFuelType(fuelPrimary, fuelSecondary, electLevel) : null,
    transmission: txRaw ? mapTransmission(txRaw) : null,
    seats: seatsRaw ? parseInt(seatsRaw) || null : null,
    vehicleType: bodyClass ? mapVehicleType(bodyClass) : null,
    doors: doorsRaw ? parseInt(doorsRaw) || null : null,
  });
}
