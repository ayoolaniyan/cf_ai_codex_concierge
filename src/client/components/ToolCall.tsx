import { getToolApproval, getToolInput, getToolOutput, getToolPartState } from "@cloudflare/ai-chat/react";
import { getToolName, type UIMessage } from "ai";

type Part = UIMessage["parts"][number];

interface Props {
	part: Part;
	onApproval: (id: string, approved: boolean) => void;
}

const LABELS: Record<string, string> = {
	startAudit: "Audit repository",
	getLatestReport: "Read latest report",
	requestException: "Exception request",
	addCustomRule: "Add custom rule",
	diffWithPrevious: "Compare with previous audit",
	scheduleReaudit: "Schedule re-audit",
};

const STATE_TEXT: Record<ReturnType<typeof getToolPartState>, string> = {
	loading: "preparing…",
	streaming: "running…",
	"waiting-approval": "needs your approval",
	approved: "approved, running…",
	complete: "done",
	error: "failed",
	denied: "rejected",
};

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null;
}

function ExceptionSummary({ input }: { input: unknown }) {
	if (!isRecord(input)) return null;
	return (
		<dl className="kv">
			<dt>Rule</dt>
			<dd className="mono">{String(input.ruleId ?? "?")}</dd>
			<dt>Reason</dt>
			<dd>{String(input.reason ?? "")}</dd>
			<dt>Valid for</dt>
			<dd>{String(input.days ?? 90)} days</dd>
		</dl>
	);
}

function outputLine(name: string, output: unknown): string | null {
	if (!isRecord(output)) return null;
	if (typeof output.error === "string") return `⚠ ${output.error}${typeof output.hint === "string" ? ` ${output.hint}` : ""}`;
	if (output.status === "running") return "Still running; the result will be posted here when it finishes.";
	if (name === "startAudit" || name === "getLatestReport") {
		if (typeof output.score === "number") return `${output.repo}: score ${output.score}/100`;
	}
	if (name === "requestException" && isRecord(output.exception)) {
		return `Waived until ${String(output.exception.expiresAt).slice(0, 10)}`;
	}
	if (name === "addCustomRule" && isRecord(output.added)) return `Added \`${String(output.added.id)}\``;
	if (name === "diffWithPrevious" && typeof output.scoreDelta === "number") {
		return `Score ${output.scoreDelta >= 0 ? "+" : ""}${output.scoreDelta} since the previous audit`;
	}
	if (name === "scheduleReaudit" && Array.isArray(output.schedules)) {
		return output.schedules.length ? `${output.schedules.length} schedule(s) active for ${String(output.repo)}` : `Schedules cancelled for ${String(output.repo)}`;
	}
	return null;
}

export function ToolCall({ part, onApproval }: Props) {
	const name = getToolName(part as Parameters<typeof getToolName>[0]);
	const state = getToolPartState(part);
	const approval = getToolApproval(part);
	const input = getToolInput(part);
	const line = state === "complete" ? outputLine(name, getToolOutput(part)) : null;

	return (
		<div className={`tool tool-${state}`}>
			<div className="tool-head">
				<span className="tool-name">{LABELS[name] ?? name}</span>
				<span className="tool-state">{STATE_TEXT[state]}</span>
			</div>
			{name === "requestException" && <ExceptionSummary input={input} />}
			{state === "waiting-approval" && approval && (
				<div className="approval">
					<button type="button" className="btn btn-approve" onClick={() => onApproval(approval.id, true)}>
						Approve
					</button>
					<button type="button" className="btn btn-reject" onClick={() => onApproval(approval.id, false)}>
						Reject
					</button>
				</div>
			)}
			{line && <div className="tool-output">{line}</div>}
		</div>
	);
}
