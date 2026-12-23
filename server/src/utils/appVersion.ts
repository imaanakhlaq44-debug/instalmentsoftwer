/**
 * Whether a handset app version ("1.9.1") is at least `minimum`. A version that
 * was never reported counts as new enough: only a known old build is held back.
 */
export function appAtLeast(version: string | null | undefined, minimum: string): boolean {
  if (!version) return true;
  const have = version.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const need = minimum.split('.').map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(have.length, need.length); i += 1) {
    const diff = (have[i] ?? 0) - (need[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return true;
}
