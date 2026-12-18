import { useState } from "react";

const KEY = "codex-concierge:session";

/** One agent instance per browser; ?session=<id> lets you open a specific one. */
export function useSessionId(): [string, () => void] {
	const [id, setId] = useState(() => {
		const fromUrl = new URL(window.location.href).searchParams.get("session");
		const existing = fromUrl ?? localStorage.getItem(KEY);
		const sessionId = existing && /^[\w-]{4,64}$/.test(existing) ? existing : crypto.randomUUID();
		localStorage.setItem(KEY, sessionId);
		return sessionId;
	});
	const reset = () => {
		const next = crypto.randomUUID();
		localStorage.setItem(KEY, next);
		setId(next);
	};
	return [id, reset];
}
