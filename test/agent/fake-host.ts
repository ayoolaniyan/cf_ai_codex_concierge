import { codexRules, validateCustomRule } from "../../src/codex/custom-rules";
import { evaluate } from "../../src/codex/engine";
import type { CustomRule } from "../../src/codex/types";
import type { AuditOutcome, ToolHost } from "../../src/agent/tools";
import type { RepoRef } from "../../src/github/repo-ref";
import type { AuditReport, CodexExceptionRecord } from "../../src/shared/types";
import { compliantSnapshot } from "../fixtures";

export function reportFor(repo: string, mutate?: (s: ReturnType<typeof compliantSnapshot>) => void): AuditReport {
	const s = compliantSnapshot();
	mutate?.(s);
	const r = evaluate(s);
	return {
		id: "a1",
		repo,
		commitSha: "8e5e7e5ab8b370d6c329ec480221332ada57f0ab",
		defaultBranch: "main",
		createdAt: "2026-12-15T12:00:00.000Z",
		score: r.score,
		summary: r.summary,
		findings: r.findings,
		truncated: false,
		triageStatus: "skipped",
		triage: null,
	};
}

/** In-memory ToolHost double. */
export class FakeHost implements ToolHost {
	activeRepo: string | null = null;
	customRules: CustomRule[] = [];
	reports = new Map<string, AuditReport>();
	exceptions: (CodexExceptionRecord & { days: number })[] = [];
	auditCalls: RepoRef[] = [];
	nextAudit: AuditOutcome | null = null;

	rules() {
		return codexRules(this.customRules);
	}
	async audit(ref: RepoRef): Promise<AuditOutcome> {
		this.auditCalls.push(ref);
		const outcome = this.nextAudit ?? { ok: true, report: reportFor(`${ref.owner}/${ref.repo}`.toLowerCase()) };
		if (outcome.ok === true) {
			this.reports.set(outcome.report.repo, outcome.report);
			this.activeRepo = outcome.report.repo;
		}
		return outcome;
	}
	latestReport(repo: string) {
		return this.reports.get(repo);
	}
	addCustomRule(rule: CustomRule) {
		const v = validateCustomRule(rule, this.customRules);
		if (v.ok) this.customRules.push(v.rule);
		return v;
	}
	addException(input: { repo: string; ruleId: string; reason: string; days: number }): CodexExceptionRecord & { days: number } {
		const rec = { id: `e${this.exceptions.length}`, createdAt: "2026-12-15T00:00:00.000Z", expiresAt: `+${input.days}d`, ...input };
		this.exceptions.push(rec);
		return rec;
	}
}
