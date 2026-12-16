import { diffFindings } from "../codex/diff";
import { truncate } from "../codex/paths";
import { type Rule, SEVERITIES, type Severity } from "../codex/types";
import type { AuditReport } from "../shared/types";

/** Max characters of evidence/excerpts per finding sent to the model (~2 KB). */
export const MAX_FINDING_EXCERPT = 2000;

/** Higher = more severe (SEVERITIES is ordered low → critical). */
const severityRank = (s: Severity) => SEVERITIES.indexOf(s);

function evidenceExcerpt(evidence: string[] | undefined, budget = MAX_FINDING_EXCERPT): string[] | undefined {
	if (!evidence?.length) return undefined;
	const out: string[] = [];
	let used = 0;
	for (const e of evidence) {
		if (used + e.length > budget) {
			out.push(`… ${evidence.length - out.length} more`);
			break;
		}
		out.push(e);
		used += e.length;
	}
	return out.map((e) => truncate(e, 300));
}

/**
 * Compact, structured view of a report for the LLM. Never contains raw file
 * contents, only deterministic findings plus bounded evidence.
 */
export function reportForModel(report: AuditReport, rules: readonly Rule[]) {
	const meta = new Map(rules.map((r) => [r.id, r]));
	const failed = report.findings
		.filter((f) => !f.passed && !f.waived)
		.sort((a, b) => severityRank(b.severity) - severityRank(a.severity))
		.map((f) => ({
			ruleId: f.ruleId,
			severity: f.severity,
			message: f.message,
			evidence: evidenceExcerpt(f.evidence),
			whyItMatters: meta.get(f.ruleId)?.rationale,
		}));
	return {
		repo: report.repo,
		auditedAt: report.createdAt,
		commit: report.commitSha?.slice(0, 7) ?? null,
		score: report.score,
		failedBySeverity: report.summary.failedBySeverity,
		failed,
		waived: report.findings.filter((f) => f.waived).map((f) => ({ ruleId: f.ruleId, reason: f.waived?.reason, expiresAt: f.waived?.expiresAt })),
		passed: report.findings.filter((f) => f.passed).map((f) => f.ruleId),
		...(report.truncated ? { note: "GitHub truncated the file tree; results may be incomplete." } : {}),
		...(report.triage ? { triage: report.triage } : {}),
	};
}

/** Full detail for one rule, used to answer "how do I fix X?". */
export function findingDetail(report: AuditReport, rules: readonly Rule[], ruleId: string) {
	const finding = report.findings.find((f) => f.ruleId === ruleId);
	const rule = rules.find((r) => r.id === ruleId);
	if (!finding || !rule) return { error: `No finding for rule "${ruleId}" in the latest audit of ${report.repo}.`, knownRuleIds: report.findings.map((f) => f.ruleId) };
	return {
		repo: report.repo,
		defaultBranch: report.defaultBranch,
		ruleId,
		severity: finding.severity,
		passed: finding.passed,
		waived: finding.waived ?? null,
		message: finding.message,
		evidence: evidenceExcerpt(finding.evidence),
		ruleDescription: rule.description,
		whyItMatters: rule.rationale,
	};
}

/**
 * Deterministic markdown summary, used when a result must be posted to chat
 * without an LLM turn (e.g. the chat stopped waiting, or a scheduled audit).
 */
export function reportMarkdown(report: AuditReport, rules: readonly Rule[]): string {
	const view = reportForModel(report, rules);
	const lines = [`**Audit of \`${report.repo}\` complete: score ${report.score}/100** (commit \`${view.commit ?? "?"}\`)`];
	if (report.triage?.summary) lines.push("", report.triage.summary);
	if (view.failed.length === 0) lines.push("", "All codex rules pass.");
	for (const sev of [...SEVERITIES].reverse()) {
		const items = view.failed.filter((f) => f.severity === sev);
		if (items.length === 0) continue;
		lines.push("", `**${sev}**`, ...items.map((f) => `- \`${f.ruleId}\`: ${f.message}`));
	}
	if (view.waived.length > 0) lines.push("", `Waived: ${view.waived.map((w) => `\`${w.ruleId}\``).join(", ")}`);
	if (report.triageStatus === "unavailable") lines.push("", "_LLM triage was unavailable; this summary comes straight from the deterministic rules._");
	return lines.join("\n");
}

const short = (sha: string | null) => sha?.slice(0, 7) ?? null;

/** Structured comparison of the two most recent audits, for the LLM. */
export function diffForModel(previous: AuditReport, current: AuditReport) {
	const d = diffFindings(previous.findings, current.findings);
	return {
		repo: current.repo,
		from: { auditedAt: previous.createdAt, score: previous.score, commit: short(previous.commitSha) },
		to: { auditedAt: current.createdAt, score: current.score, commit: short(current.commitSha) },
		scoreDelta: current.score - previous.score,
		commitChanged: previous.commitSha !== current.commitSha,
		newFailures: d.newFailures,
		resolved: d.resolved,
		newlyWaived: d.newlyWaived,
		waiverEnded: d.waiverEnded,
		stillFailing: d.stillFailing.map((f) => f.ruleId),
		addedRules: d.addedRules,
		removedRules: d.removedRules,
	};
}

const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

/** Deterministic markdown for "what changed", appended to posted (e.g. scheduled) audit results. */
export function diffMarkdown(previous: AuditReport, current: AuditReport): string {
	const v = diffForModel(previous, current);
	const lines = [`**Since ${v.from.auditedAt.slice(0, 16).replace("T", " ")} UTC:** score ${v.from.score} → ${v.to.score} (${signed(v.scoreDelta)})${v.commitChanged ? `, commit \`${v.from.commit}\` → \`${v.to.commit}\`` : ", same commit"}`];
	const list = (label: string, items: { ruleId: string }[]) => {
		if (items.length) lines.push(`- ${label}: ${items.map((i) => `\`${i.ruleId}\``).join(", ")}`);
	};
	list("New failures", v.newFailures);
	list("Resolved", v.resolved);
	list("Newly waived", v.newlyWaived);
	list("Waiver ended", v.waiverEnded);
	list("New rules", v.addedRules.map((ruleId) => ({ ruleId })));
	if (lines.length === 1) lines.push("- No rule changed status.");
	return lines.join("\n");
}
