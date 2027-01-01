/**
 * Brief 54 verification: simulate the guest-checkout → register race.
 * Uses raw fetch to avoid the WebSocket error on Node 20.
 * Run with:
 *   PATH="/Users/sudipbiswas/.nvm/versions/node/v20.20.2/bin:$PATH" npx tsx scripts/verify-brief54.ts
 */
import * as dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

const AUTH_BASE = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1`;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string;
const SRK = process.env.SUPABASE_SERVICE_ROLE_KEY as string;

const TEST_EMAIL = `brief54-test-${Date.now()}@cascade-dryrun.invalid`;

async function authAdmin(path: string, body?: unknown) {
  const res = await fetch(`${AUTH_BASE}/admin${path}`, {
    method: body ? "POST" : "GET",
    headers: { apikey: SRK, Authorization: `Bearer ${SRK}`, "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`Auth admin ${path} → ${res.status}: ${JSON.stringify(json)}`);
  return json;
}

async function authAnon(path: string, body?: unknown) {
  const res = await fetch(`${AUTH_BASE}${path}`, {
    method: "POST",
    headers: { apikey: ANON, Authorization: `Bearer ${ANON}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

async function main() {
  console.log("── Step 1: guest checkout creates confirmed account (no password) ────");
  const created = await authAdmin("/users", { email: TEST_EMAIL, email_confirm: true });
  console.log(`  user id    : ${created.id}`);
  console.log(`  email      : ${TEST_EMAIL}`);
  console.log(`  identities : [${(created.identities ?? []).map((i: { provider: string }) => i.provider).join(", ")}]`);

  console.log("\n── Step 2: RegisterForm calls signUp with same email + new password ───");
  const { status, data: result } = await authAnon("/signup", {
    email: TEST_EMAIL,
    password: "NewPassword123!",
    data: { full_name: "Test User" },
  });
  console.log(`  HTTP status      : ${status}`);
  console.log(`  error            : ${result.error ?? result.msg ?? result.message ?? "null"}`);
  console.log(`  result.access_token: ${result.access_token ? "PRESENT" : "null"}`);
  console.log(`  result.user.id   : ${result.id ?? result.user?.id ?? "null"}`);
  const identities: unknown[] = result.identities ?? result.user?.identities ?? [];
  console.log(`  identities.length: ${identities.length}`);
  console.log(`  identities       : ${JSON.stringify(identities)}`);

  // The Supabase JS SDK wraps this: session = access_token present, error = msg/error field
  const hasSession = !!result.access_token;
  const errorMsg = result.error ?? result.msg ?? result.message ?? null;
  const fakeSuccess = !errorMsg && !hasSession && identities.length === 0;
  console.log(`\n  no error + no session + identities.length===0: ${fakeSuccess}`);

  if (fakeSuccess) {
    console.log("  → Fix branch fires: would call signInWithOtp ✓");
    console.log("  → User would see: \"We've sent a sign-in link to <email>\" ✓");
  } else if (errorMsg && /already registered/i.test(String(errorMsg))) {
    console.log("  → Existing error branch catches it (not this bug)");
  } else {
    console.log(`  → Unexpected: status=${status}, error=${errorMsg}, session=${hasSession}`);
  }

  // Cleanup
  await fetch(`${AUTH_BASE}/admin/users/${created.id}`, {
    method: "DELETE",
    headers: { apikey: SRK, Authorization: `Bearer ${SRK}` },
  });
  console.log(`\nTest user ${created.id} deleted ✓`);
}

main().catch((err) => { console.error(err); process.exit(1); });
