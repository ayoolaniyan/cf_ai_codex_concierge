import { tool } from "ai";
import { z } from "zod";
import { type CustomRule, type Rule, SEVERITIES } from "../codex/types";
import { parseRepoRef, type RepoRef } from "../github/repo-ref";
import type { AuditReport, CodexExceptionRecord, ScheduleSummary } from "../shared/types";
import { diffForModel, findingDetail, reportForModel } from "./report-view";

export type AuditOutcome =
	| { ok: true; report: AuditReport }
	| { ok: false; error: string; hint?: string }
	/** The workflow is still going after the tool's wait window; results get posted to chat later. */
	| { ok: "running"; repo: string };

/** What the tools need from the agent. Keeps tools testable without a Durable Object. */
export interface ToolHost {
	readonly activeRepo: string | null;
	rules(): Rule[];
	audit(ref: RepoRef): Promise<AuditOutcome>;
	latestReport(repo: string): AuditReport | undefined;
	addCustomRule(rule: CustomRule): { ok: true; rule: CustomRule } | { ok: false; error: string };
	addException(input: { repo: string; ruleId: string; reason: string; days: number }): Promise<CodexExceptionRecord>;
	/** The two most recent audits, newest first. */
	recentAudits(repo: string, limit: number): AuditReport[];
	scheduleReaudit(repo: string, cadence: ScheduleRequest): Promise<{ ok: true; schedules: ScheduleSummary[]; cancelled: number } | { ok: false; error: string }>;
}

export type ScheduleRequest = "daily" | "once" | "off";

/** Maps whatever the model sends ("every day", "in 1 minute", "stop") to a cadence. */
export function toCadence(input: string): ScheduleRequest {
	const s = input.toLowerCase();
	if (/\b(off|stop|cancel|disable|none|remove)\b/.test(s)) return "off";
	if (/\b(once|minute|min|now|test|demo|soon)\b|^\s*1\b/.test(s)) return "once";
	return "daily";
}

/**
 * Llama 3.3 follows instructions placed in tool results more reliably than
 * ones in a long system prompt, so the audit result carries its reply format.
 */
export const AUDIT_REPLY_FORMAT =
	"Start with '**Score: N/100**'. Then list failed rules grouped under severity headings (critical, high, medium, low), each as '- `rule-id`: message'. Then 'Top 3 fixes', using triage.topFixes if present, each with one sentence on why it matters. Mention waived rules. Use only this data.";

export const DEFAULT_EXCEPTION_DAYS = 90;
export const MAX_EXCEPTION_DAYS = 365;

/** Llama sometimes wraps ids in backticks/quotes or passes "" for omitted fields. */
const clean = (s: string | undefined) => s?.trim().replace(/^[`'"]+|[`'"]+$/g, "") || undefined;

/** Normalizes paths given as an array, a JSON array string, or a comma-separated string. */
export function toPathList(paths: string[] | string): string[] {
	if (Array.isArray(paths)) return paths;
	try {
		const parsed: unknown = JSON.parse(paths);
		if (Array.isArray(parsed)) return parsed.filter((p): p is string => typeof p === "string");
	} catch {
		// not JSON
	}
	return paths.split(",").map((p) => clean(p) ?? "").filter(Boolean);
}

function resolveRepo(host: ToolHost, input: string | undefined): string | null {
	const ref = input ? parseRepoRef(clean(input) ?? "") : null;
	return ref ? `${ref.owner}/${ref.repo}`.toLowerCase() : host.activeRepo;
}

const exceptionInput = z.object({
	ruleId: z.string().describe("Rule id to waive, e.g. pinned-actions"),
	reason: z.string().describe("Why the exception is needed"),
	days: z.coerce.number().optional().describe(`Validity in days (default ${DEFAULT_EXCEPTION_DAYS}, max ${MAX_EXCEPTION_DAYS})`),
});
type ExceptionInput = z.infer<typeof exceptionInput>;

/** Returns an error message, or null if the exception request can go to a human. */
function exceptionProblem(host: ToolHost, input: ExceptionInput): string | null {
	if (!host.activeRepo) return "No active repository. Run an audit first.";
	const ruleId = clean(input.ruleId);
	if (!ruleId || !host.rules().some((r) => r.id === ruleId)) return `Unknown rule "${input.ruleId}".`;
	if (!clean(input.reason)) return "A reason is required.";
	return null;
}

export function createTools(host: ToolHost) {
	return {
		startAudit: tool({
			description: "Audit a public GitHub repository against the codex. Runs the deterministic rules and stores the report.",
			inputSchema: z.object({ repo: z.string().describe("owner/repo or a github.com URL") }),
			execute: async ({ repo }) => {
				const ref = parseRepoRef(clean(repo) ?? "");
				if (!ref) return { error: `"${repo}" is not a valid GitHub repository. Use owner/repo or a github.com URL.` };
				const outcome = await host.audit(ref);
				if (outcome.ok === "running") {
					return { status: "running", repo: outcome.repo, note: "The audit is still running. The result will be posted in this chat when it finishes." };
				}
				if (!outcome.ok) return { error: outcome.error, hint: outcome.hint };
				return { ...reportForModel(outcome.report, host.rules()), replyFormat: AUDIT_REPLY_FORMAT };
			},
		}),

		getLatestReport: tool({
			description: "Get the latest stored audit report. Omit repo for the active repo. Pass ruleId for one rule's details.",
			inputSchema: z.object({
				repo: z.string().optional().describe("owner/repo; omit for the active repo"),
				ruleId: z.string().optional().describe("Rule id for details, e.g. codeowners-present"),
			}),
			execute: async ({ repo, ruleId }) => {
				const key = resolveRepo(host, repo);
				if (!key) return { error: "No repository has been audited yet." };
				const report = host.latestReport(key);
				if (!report) return { error: `No audit stored for ${key}. Run startAudit first.` };
				const id = clean(ruleId);
				return id ? findingDetail(report, host.rules(), id) : reportForModel(report, host.rules());
			},
		}),

		requestException: tool({
			description: "Request a time-limited exception (waiver) for a rule on the active repo. A human must approve it.",
			inputSchema: exceptionInput,
			// Invalid requests skip the approval prompt and fail fast in execute().
			needsApproval: async (input) => exceptionProblem(host, input) === null,
			execute: async (input) => {
				const problem = exceptionProblem(host, input);
				if (problem || !host.activeRepo) return { approved: false, error: problem };
				const days = Math.min(Math.max(Math.round(input.days ?? DEFAULT_EXCEPTION_DAYS), 1), MAX_EXCEPTION_DAYS);
				const exception = await host.addException({ repo: host.activeRepo, ruleId: clean(input.ruleId) ?? "", reason: clean(input.reason) ?? "", days });
				return { approved: true, exception, note: "Approved by a human. Applies from the next audit." };
			},
		}),

		diffWithPrevious: tool({
			description: "Compare the latest audit with the previous one: new failures, resolved findings, waivers and score change.",
			inputSchema: z.object({ repo: z.string().optional().describe("owner/repo; omit for the active repo") }),
			execute: async ({ repo }) => {
				const key = resolveRepo(host, repo);
				if (!key) return { error: "No repository has been audited yet." };
				const [current, previous] = host.recentAudits(key, 2);
				if (!current) return { error: `No audit stored for ${key}. Run startAudit first.` };
				if (!previous) return { error: `Only one audit of ${key} is stored, so there is nothing to compare yet. Re-audit to compare.` };
				return diffForModel(previous, current);
			},
		}),

		scheduleReaudit: tool({
			description: "Schedule re-audits of the active repo: 'daily' (08:00 UTC, expires after 7 days), 'once' (in 1 minute) or 'off' (cancel). Max 2 per session.",
			inputSchema: z.object({
				cadence: z.string().describe("daily, once, or off"),
				repo: z.string().optional().describe("owner/repo; omit for the active repo"),
			}),
			execute: async ({ cadence, repo }) => {
				const key = resolveRepo(host, repo);
				if (!key) return { error: "No repository to schedule. Run an audit first." };
				const result = await host.scheduleReaudit(key, toCadence(cadence));
				if (!result.ok) return { error: result.error };
				return {
					repo: key,
					cadence: toCadence(cadence),
					cancelled: result.cancelled,
					schedules: result.schedules,
					note: "Results of scheduled audits are posted in this chat, with a diff against the previous audit.",
				};
			},
		}),

		addCustomRule: tool({
			description: "Add a custom codex rule requiring that one of the given files exists in every audited repo.",
			inputSchema: z.object({
				id: z.string().describe("kebab-case id, e.g. changelog-present"),
				severity: z.enum(SEVERITIES),
				description: z.string().describe("One sentence, e.g. 'A CHANGELOG.md exists'"),
				// Llama sometimes sends the array as a JSON string; accept both.
				paths: z.union([z.array(z.string()), z.string()]).describe("Accepted file paths, e.g. ['CHANGELOG.md']"),
			}),
			execute: async ({ id, severity, description, paths }) => {
				const result = host.addCustomRule({ id: clean(id) ?? "", severity, description, kind: "file-exists", anyOf: toPathList(paths) });
				return result.ok ? { added: result.rule, note: "Applies from the next audit." } : { error: result.error };
			},
		}),
	};
}

export type CodexTools = ReturnType<typeof createTools>;
