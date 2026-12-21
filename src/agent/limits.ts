/**
 * Abuse limits for one agent instance (one browser session). Pure functions, so the
 * rules are unit-tested without a Durable Object; CodexAgent supplies the counts.
 */

/** Recurring or pending re-audit schedules one session may hold at a time. */
export const MAX_ACTIVE_SCHEDULES = 2;
/** A daily re-audit cancels itself this long after it was created. */
export const SCHEDULE_TTL_MS = 7 * 86_400_000;
/** Audits (chat or scheduled) one session may start in a rolling hour. */
export const MAX_AUDITS_PER_HOUR = 10;
export const AUDIT_WINDOW_MS = 3_600_000;

/**
 * Returns an error if starting one more schedule would exceed the cap.
 * `replaced` counts the existing schedules this request cancels first (a new daily
 * schedule replaces the repo's old one), so re-scheduling a repo never trips the cap.
 */
export function scheduleLimitError(active: number, replaced = 0): string | null {
	if (active - replaced < MAX_ACTIVE_SCHEDULES) return null;
	return `Schedule limit reached: at most ${MAX_ACTIVE_SCHEDULES} scheduled re-audits per session. Cancel one first (cadence "off").`;
}

/** Returns an error if `startTimes` (epoch ms) already fill the rolling one-hour window. */
export function auditRateLimitError(startTimes: number[], now: number): string | null {
	const recent = startTimes.filter((t) => now - t < AUDIT_WINDOW_MS).sort((a, b) => a - b);
	if (recent.length < MAX_AUDITS_PER_HOUR) return null;
	// A slot frees up when the oldest start in the window ages out.
	const oldest = recent[recent.length - MAX_AUDITS_PER_HOUR] ?? now;
	const minutes = Math.max(1, Math.ceil((oldest + AUDIT_WINDOW_MS - now) / 60_000));
	return `Audit limit reached: at most ${MAX_AUDITS_PER_HOUR} audits per hour in this session. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}

/** True once a schedule created with `expiresAt` (ISO) should stop running. */
export function isScheduleExpired(expiresAt: string | undefined, now: number): boolean {
	return expiresAt !== undefined && Date.parse(expiresAt) <= now;
}
