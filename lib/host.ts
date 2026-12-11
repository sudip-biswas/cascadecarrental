/** Guest-facing host name.
 *
 * Returns `display_name` as-is when set — no first-name extraction, so
 * "Cascade Car Rental" is never shortened to "Cascade".
 * Falls back to the first word of `full_name`, or `fallback`.
 */
export function guestHostName(
  profile: { display_name?: string | null; full_name?: string | null } | null | undefined,
  fallback = "your host"
): string {
  if (!profile) return fallback;
  if (profile.display_name) return profile.display_name;
  return profile.full_name?.trim().split(/\s+/)[0] || fallback;
}
