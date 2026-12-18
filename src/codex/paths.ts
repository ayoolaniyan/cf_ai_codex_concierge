/** Small, pure helpers for matching repo paths. */

export function basename(path: string): string {
	const i = path.lastIndexOf("/");
	return i === -1 ? path : path.slice(i + 1);
}

export function dirname(path: string): string {
	const i = path.lastIndexOf("/");
	return i === -1 ? "" : path.slice(0, i);
}

/** Returns the first path whose lowercase form is in `candidates` (lowercase). */
export function findFirst(paths: string[], candidates: readonly string[]): string | undefined {
	const wanted = new Set(candidates.map((c) => c.toLowerCase()));
	return paths.find((p) => wanted.has(p.toLowerCase()));
}

export function isWorkflowFile(path: string): boolean {
	return /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(path);
}

export function byteLength(text: string): number {
	return new TextEncoder().encode(text).byteLength;
}

/** Caps a string for evidence/LLM payloads, marking truncation. */
export function truncate(text: string, max: number): string {
	return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}
