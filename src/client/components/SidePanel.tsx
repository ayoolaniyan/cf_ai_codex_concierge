import { useEffect, useState } from "react";
import type { CodexState } from "../../shared/types";

const DAY_MS = 86_400_000;

function relative(iso: string, now: number): string {
	const diff = Date.parse(iso) - now;
	const abs = Math.abs(diff);
	const unit = abs >= DAY_MS ? [DAY_MS, "d"] : abs >= 3_600_000 ? [3_600_000, "h"] : [60_000, "m"];
	const n = Math.max(1, Math.round(abs / (unit[0] as number)));
	return diff >= 0 ? `in ${n}${unit[1]}` : `${n}${unit[1]} ago`;
}

const Badge = ({ severity }: { severity: string }) => <span className={`sev sev-${severity}`}>{severity}</span>;

function Section({ title, count, children }: { title: string; count?: number; children: React.ReactNode }) {
	return (
		<section className="panel-section">
			<h2>
				{title}
				{count !== undefined && <span className="count">{count}</span>}
			</h2>
			{children}
		</section>
	);
}

/** Codex, active exceptions, audit history and schedules: all from synced agent state. */
/** Current time, refreshed every `intervalMs`, so relative times and expiries stay current without impure renders. */
function useNow(intervalMs: number): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const id = setInterval(() => setNow(Date.now()), intervalMs);
		return () => clearInterval(id);
	}, [intervalMs]);
	return now;
}

export function SidePanel({ state }: { state: CodexState }) {
	// Older persisted state may predate these fields until the agent refreshes it.
	const now = useNow(60_000);
	const codex = state.codex ?? [];
	const exceptions = (state.exceptions ?? []).filter((e) => Date.parse(e.expiresAt) > now);
	const history = state.history ?? [];
	const schedules = state.schedules ?? [];

	return (
		<aside className="side-panel" aria-label="Codex memory">
			<Section title="Audit history" count={history.length}>
				{history.length === 0 ? (
					<p className="muted">No audits yet{state.activeRepo ? ` for ${state.activeRepo}` : ""}.</p>
				) : (
					<ol className="history">
						{history.map((h, i) => {
							const older = history[i + 1];
							const delta = older ? h.score - older.score : null;
							return (
								<li key={h.id}>
									<span className="score-bar" style={{ width: `${h.score}%` }} aria-hidden />
									<span className="history-score">{h.score}</span>
									{delta !== null && delta !== 0 && <span className={delta > 0 ? "delta-up" : "delta-down"}>{delta > 0 ? `+${delta}` : delta}</span>}
									<span className="muted">
										{relative(h.createdAt, now)} · {h.failed} failed{h.waived ? ` · ${h.waived} waived` : ""}
										{h.triageStatus === "unavailable" ? " · no triage" : ""}
									</span>
								</li>
							);
						})}
					</ol>
				)}
			</Section>

			<Section title="Active exceptions" count={exceptions.length}>
				{exceptions.length === 0 ? (
					<p className="muted">None. Exceptions need human approval.</p>
				) : (
					<ul className="plain">
						{exceptions.map((e) => (
							<li key={e.id}>
								<code>{e.ruleId}</code> <span className="muted">expires {relative(e.expiresAt, now)}</span>
								<div className="reason">{e.reason}</div>
							</li>
						))}
					</ul>
				)}
			</Section>

			<Section title="Scheduled audits" count={schedules.length}>
				{schedules.length === 0 ? (
					<p className="muted">None. Try “Re-audit this every day”.</p>
				) : (
					<ul className="plain">
						{schedules.map((s) => (
							<li key={s.id}>
								<code>{s.repo}</code> <span className="muted">{s.cadence === "daily" ? "daily 08:00 UTC" : "once"} · next {relative(s.nextRunAt, now)}{s.expiresAt ? ` · ends ${relative(s.expiresAt, now)}` : ""}</span>
							</li>
						))}
					</ul>
				)}
			</Section>

			<Section title="Codex" count={codex.length}>
				<ul className="plain codex">
					{codex.map((r) => (
						<li key={r.id} title={r.description}>
							<Badge severity={r.severity} /> <code>{r.id}</code>
							{!r.builtIn && <span className="custom-tag">custom</span>}
						</li>
					))}
				</ul>
			</Section>
		</aside>
	);
}
