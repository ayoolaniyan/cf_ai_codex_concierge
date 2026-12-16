import { useAgentChat } from "@cloudflare/ai-chat/react";
import { useAgent } from "agents/react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import type { CodexState } from "../shared/types";
import { AuditProgress } from "./components/AuditProgress";
import { MessageView } from "./components/MessageView";
import { SidePanel } from "./components/SidePanel";
import { type ConnectionState, StatusBar } from "./components/StatusBar";
import { useSessionId } from "./hooks/useSessionId";

const SUGGESTIONS = [
	"Audit github.com/cloudflare/workers-sdk",
	"How do I fix the missing CODEOWNERS?",
	"Request an exception for pinned-actions. We vendor our actions.",
	"What changed since the last audit?",
	"Re-audit this every day",
	"Add a rule: every repo must have a CHANGELOG.md",
];

export function App() {
	const [sessionId, resetSession] = useSessionId();
	const [connection, setConnection] = useState<ConnectionState>("connecting");
	const [state, setState] = useState<CodexState>();
	const [input, setInput] = useState("");
	const bottomRef = useRef<HTMLDivElement>(null);

	const agent = useAgent<CodexState>({
		agent: "CodexAgent",
		name: sessionId,
		onStateUpdate: (next) => setState(next),
		onOpen: () => setConnection("open"),
		onClose: () => setConnection("closed"),
	});

	const { messages, sendMessage, status, clearHistory, addToolApprovalResponse, stop } = useAgentChat({ agent });
	const busy = status === "submitted" || status === "streaming";

	// biome-ignore lint/correctness/useExhaustiveDependencies: scroll whenever messages change
	useEffect(() => {
		bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
	}, [messages]);

	const send = (text: string) => {
		const trimmed = text.trim();
		if (!trimmed || busy) return;
		sendMessage({ text: trimmed });
		setInput("");
	};

	const onSubmit = (e: FormEvent) => {
		e.preventDefault();
		send(input);
	};

	return (
		<div className="app">
			<header className="header">
				<div>
					<h1>Codex Concierge</h1>
					<p className="tagline">Rules decide. The LLM explains.</p>
				</div>
				<div className="header-actions">
					<button type="button" className="btn btn-ghost" onClick={clearHistory} disabled={busy || messages.length === 0}>
						Clear chat
					</button>
					<button type="button" className="btn btn-ghost" onClick={resetSession} title="Start a fresh agent with empty memory">
						New session
					</button>
				</div>
			</header>

			<StatusBar connection={connection} chatStatus={status} state={state} />
			{state && <AuditProgress audit={state.lastAudit} />}

			<div className="layout">
				<div className="chat-column">
					<main className="chat">
						{messages.length === 0 && (
							<div className="empty">
								<p>Audit a public GitHub repository against the engineering codex, then ask how to fix what it finds.</p>
								<div className="suggestions">
									{SUGGESTIONS.map((s) => (
										<button key={s} type="button" className="chip" onClick={() => send(s)} disabled={connection !== "open"}>
											{s}
										</button>
									))}
								</div>
							</div>
						)}
						{messages.map((m) => (
							<MessageView key={m.id} message={m} onApproval={(id, approved) => addToolApprovalResponse({ id, approved })} />
						))}
						<div ref={bottomRef} />
					</main>

					<form className="composer" onSubmit={onSubmit}>
						<input
							value={input}
							onChange={(e) => setInput(e.target.value)}
							placeholder="Audit github.com/owner/repo…"
							aria-label="Message"
							autoFocus
						/>
						{busy ? (
							<button type="button" className="btn" onClick={stop}>
								Stop
							</button>
						) : (
							<button type="submit" className="btn btn-primary" disabled={!input.trim() || connection !== "open"}>
								Send
							</button>
						)}
					</form>
				</div>
				{state && <SidePanel state={state} />}
			</div>
		</div>
	);
}
