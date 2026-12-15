import type { FetchLike } from "../../src/github/client";

export interface Call {
	url: string;
	headers: Record<string, string>;
}

type Route = (url: string) => Response | undefined;

/** Tiny fetch double: first matching route wins; unmatched URLs 404. */
export function mockFetch(...routes: Route[]): { fetch: FetchLike; calls: Call[] } {
	const calls: Call[] = [];
	const fetch: FetchLike = async (url, init) => {
		calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
		for (const route of routes) {
			const res = route(url);
			if (res) return res;
		}
		return new Response("Not Found", { status: 404 });
	};
	return { fetch, calls };
}

export const on =
	(fragment: string, make: () => Response): Route =>
	(url) =>
		url.includes(fragment) ? make() : undefined;

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
