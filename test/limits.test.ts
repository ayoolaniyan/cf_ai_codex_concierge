import { describe, expect, it } from "vitest";
import {
	AUDIT_WINDOW_MS,
	auditRateLimitError,
	isScheduleExpired,
	MAX_ACTIVE_SCHEDULES,
	MAX_AUDITS_PER_HOUR,
	SCHEDULE_TTL_MS,
	scheduleLimitError,
} from "../src/agent/limits";

const NOW = Date.parse("2026-12-21T12:00:00.000Z");
const MIN = 60_000;

describe("scheduleLimitError", () => {
	it("allows schedules below the cap", () => {
		expect(MAX_ACTIVE_SCHEDULES).toBe(2);
		expect(scheduleLimitError(0)).toBeNull();
		expect(scheduleLimitError(1)).toBeNull();
	});

	it("rejects a new schedule at the cap with a clear message", () => {
		expect(scheduleLimitError(2)).toMatch(/at most 2 scheduled re-audits per session/);
	});

	it("does not count schedules the request replaces", () => {
		expect(scheduleLimitError(2, 1)).toBeNull();
		expect(scheduleLimitError(3, 1)).not.toBeNull();
	});
});

describe("auditRateLimitError", () => {
	it("allows up to the hourly cap", () => {
		expect(MAX_AUDITS_PER_HOUR).toBe(10);
		const nine = Array.from({ length: 9 }, (_, i) => NOW - i * MIN);
		expect(auditRateLimitError([], NOW)).toBeNull();
		expect(auditRateLimitError(nine, NOW)).toBeNull();
	});

	it("rejects the 11th audit in an hour and says when a slot frees up", () => {
		// Oldest start 45 minutes ago → a slot frees in 15 minutes.
		const ten = Array.from({ length: 10 }, (_, i) => NOW - 45 * MIN + i * MIN);
		expect(auditRateLimitError(ten, NOW)).toBe(
			"Audit limit reached: at most 10 audits per hour in this session. Try again in 15 minutes.",
		);
	});

	it("ignores starts older than the window", () => {
		const old = Array.from({ length: 10 }, () => NOW - AUDIT_WINDOW_MS);
		expect(auditRateLimitError(old, NOW)).toBeNull();
	});

	it("never says 0 minutes", () => {
		const ten = Array.from({ length: 10 }, () => NOW - AUDIT_WINDOW_MS + 1_000);
		expect(auditRateLimitError(ten, NOW)).toMatch(/Try again in 1 minute\.$/);
	});
});

describe("isScheduleExpired", () => {
	it("expires daily schedules after 7 days", () => {
		expect(SCHEDULE_TTL_MS).toBe(7 * 86_400_000);
		const expiresAt = new Date(NOW + SCHEDULE_TTL_MS).toISOString();
		expect(isScheduleExpired(expiresAt, NOW)).toBe(false);
		expect(isScheduleExpired(expiresAt, NOW + SCHEDULE_TTL_MS)).toBe(true);
	});

	it("treats schedules without an expiry as live", () => {
		expect(isScheduleExpired(undefined, NOW)).toBe(false);
	});
});
