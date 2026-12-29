// Limits password guessing: after MAX_ATTEMPTS wrong passwords for a username,
// further attempts are refused for LOCK_MS. Counted per username rather than
// per address, because addresses are unreliable behind Docker and proxies.
// Kept in memory, so restarting the container clears it.
const MAX_ATTEMPTS = 5;
const LOCK_MS = 15 * 60 * 1000;
const MAX_TRACKED = 10_000;

const attempts = new Map<string, { count: number; at: number }>();

const keyFor = (username: string) => username.trim().toLowerCase();

// Counts an attempt *before* the password is checked, so a burst of parallel
// guesses can't slip through. Returns 0 if it may go ahead, otherwise the
// number of minutes to wait.
export function beginAttempt(username: string): number {
  const now = Date.now();
  if (attempts.size >= MAX_TRACKED) {
    attempts.forEach((a, k) => now - a.at >= LOCK_MS && attempts.delete(k));
  }
  const key = keyFor(username);
  const prev = attempts.get(key);
  const active = prev && now - prev.at < LOCK_MS ? prev : { count: 0, at: now };
  if (active.count >= MAX_ATTEMPTS) {
    return Math.max(1, Math.ceil((active.at + LOCK_MS - now) / 60_000));
  }
  attempts.set(key, { count: active.count + 1, at: now });
  return 0;
}

// The password was right: forget earlier mistakes.
export function clearAttempts(username: string): void {
  attempts.delete(keyFor(username));
}

export function lockedMessage(minutes: number): string {
  return `Too many wrong passwords. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}
