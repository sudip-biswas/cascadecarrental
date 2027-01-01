/**
 * Checks Case A (email with password account) and Case B (new email) for Brief 54.
 * Run with:
 *   PATH="/Users/sudipbiswas/.nvm/versions/node/v20.20.2/bin:$PATH" npx tsx scripts/verify-brief54-extra.ts
 */
import * as dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

const AUTH_BASE = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1`;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string;
const SRK = process.env.SUPABASE_SERVICE_ROLE_KEY as string;

async function authAdmin(path: string, body?: unknown) {
  const res = await fetch(`${AUTH_BASE}/admin${path}`, {
    method: body ? "POST" : "GET",
    headers: { apikey: SRK, Authorization: `Bearer ${SRK}`, "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`${path} → ${res.status}: ${JSON.stringify(json)}`);
  return json;
}

async function doSignUp(email: string, password: string) {
  const res = await fetch(`${AUTH_BASE}/signup`, {
    method: "POST",
    headers: { apikey: ANON, Authorization: `Bearer ${ANON}`, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, data: { full_name: "Test" } }),
  });
  return { status: res.status, data: await res.json() };
}

async function deleteUser(id: string) {
  await fetch(`${AUTH_BASE}/admin/users/${id}`, {
    method: "DELETE",
    headers: { apikey: SRK, Authorization: `Bearer ${SRK}` },
  });
}

async function main() {
  const ts = Date.now();

  // Case A: email already has a password account (confirmed, with password set)
  console.log("── Case A: email has a password account ─────────────────────────────");
  const emailA = `brief54-a-${ts}@cascade-dryrun.invalid`;
  const createdA = await authAdmin("/users", { email: emailA, password: "OldPass123!", email_confirm: true });
  console.log(`  created user ${createdA.id} with email+password`);
  const { data: rA } = await doSignUp(emailA, "NewPass456!");
  const idA: unknown[] = rA.identities ?? rA.user?.identities ?? [];
  const hasSession = !!rA.access_token;
  const errorMsg = rA.error ?? rA.msg ?? rA.message ?? null;
  console.log(`  identities.length: ${idA.length}  session: ${hasSession}  error: ${errorMsg ?? "null"}`);
  const fakeA = !errorMsg && !hasSession && idA.length === 0;
  console.log(`  fix branch fires (fake-success): ${fakeA}`);
  await deleteUser(createdA.id);

  // Case B: brand-new email (normal happy path — fix must NOT touch this)
  console.log("\n── Case B: brand-new email (normal registration) ────────────────────");
  const emailB = `brief54-b-${ts}@cascade-dryrun.invalid`;
  const { status: sB, data: rB } = await doSignUp(emailB, "BrandNew123!");
  const idB: unknown[] = rB.identities ?? rB.user?.identities ?? [];
  const sessionB = !!rB.access_token;
  const errB = rB.error ?? rB.msg ?? rB.message ?? null;
  console.log(`  HTTP ${sB}  identities.length: ${idB.length}  session: ${sessionB}  error: ${errB ?? "null"}`);
  const fakeB = !errB && !sessionB && idB.length === 0;
  console.log(`  fix branch fires (should be false): ${fakeB}`);
  if (rB.id) await deleteUser(rB.id);
  else if (rB.user?.id) await deleteUser(rB.user.id);
}

main().catch((e) => { console.error(e); process.exit(1); });
