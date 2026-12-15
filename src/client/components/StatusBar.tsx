import type { CodexState } from "../../shared/types";

export type ConnectionState = "connecting" | "open" | "closed";

interface Props {
	connection: ConnectionState;
	chatStatus: string;
	state: CodexState | undefined;
}

const dot = (tone: "ok" | "busy" | "bad" | "idle") => <span className={`dot dot-${tone}`} aria-hidden />;

export function StatusBar({ connection, chatStatus, state }: Props) {
	const audit = state?.lastAudit;
	const busy = chatStatus === "submitted" || chatStatus === "streaming";
	return (
		<div className="status-bar" role="status" aria-live="polite">
			<span>
				{dot(connection === "open" ? "ok" : connection === "connecting" ? "busy" : "bad")}
				{connection === "open" ? "Connected" : connection === "connecting" ? "Connecting…" : "Disconnected"}
			</span>
			<span>
				{dot(busy ? "busy" : "idle")}
				{busy ? "Thinking…" : "Ready"}
			</span>
			{state?.activeRepo && <span className="mono">{state.activeRepo}</span>}
			{audit && audit.status !== "idle" && (
				<span className={`audit-pill audit-${audit.status}`} title={audit.message}>
					{audit.status === "running" && `Auditing ${audit.repo}…`}
					{audit.status === "complete" && `Score ${audit.score}/100`}
					{audit.status === "error" && "Audit failed"}
				</span>
			)}
		</div>
	);
}
