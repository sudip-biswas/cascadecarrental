import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { fail, requireAdminApi } from "@/app/(host)/host/admin/_lib/admin";

const schema = z
  .object({ approved: z.boolean() })
  .refine((v) => typeof v.approved === "boolean");

/** Approve or un-approve a vehicle listing. */
export async function PATCH(req: Request, ctx: RouteContext<"/api/admin/vehicles/[vehicleId]">) {
  const { denied } = await requireAdminApi();
  if (denied) return denied;
  const { vehicleId } = await ctx.params;

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail("approved (boolean) required.", 400);

  const admin = createAdminClient();
  const { data: vehicle } = await admin.from("vehicles").select("id").eq("id", vehicleId).maybeSingle();
  if (!vehicle) return fail("Vehicle not found.", 404);

  const now = new Date().toISOString();
  const { error } = await admin
    .from("vehicles")
    .update({ approved_at: parsed.data.approved ? now : null, updated_at: now })
    .eq("id", vehicleId);
  if (error) return fail("Couldn't save. Try again.", 500);

  return NextResponse.json({ ok: true });
}
