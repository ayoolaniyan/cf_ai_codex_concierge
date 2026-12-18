import { describe, expect, it } from "vitest";
import { GitHubClient } from "../src/github/client";
import type { AuditProgress, AuditStepId } from "../src/shared/audit-steps";
import type { AuditReport, Triage } from "../src/shared/types";
import { decodeAuditError, encodeAuditError } from "../src/workflows/errors";
import { type AuditParams, type PipelineDeps, runAuditPipeline, type StepConfig, type StepRunner } from "../src/workflows/pipeline";
import type { TriageInput } from "../src/workflows/triage";
import { LONG_README, SHA, pinnedWorkflow } from "./fixtures";
import { json, mockFetch, on } from "./github/mock-fetch";

const PARAMS: AuditParams = {
	owner: "acme",
	repo: "demo",
	auditId: "audit-1",
	requestedAt: "2026-12-16T10:00:00.000Z",
	customRules: [],
	exceptions: [],
};

const REPO = { name: "demo", owner: { login: "acme" }, default_branch: "main", private: false, archived: false, html_url: "", description: null };

/** Mimics WorkflowStep#do: retries thrown errors up to retries.limit, then rethrows. */
class FakeStep implements StepRunner {
	calls: { name: AuditStepId; attempts: number }[] = [];
	async do<T>(name: AuditStepId, config: StepConfig, fn: () => Promise<T>): Promise<T> {
		const limit = config.retries?.limit ?? 5;
		let lastError: unknown;
		for (let attempt = 1; attempt <= limit + 1; attempt++) {
			try {
				const value = await fn();
				this.calls.push({ name, attempts: attempt });
				return JSON.parse(JSON.stringify(value ?? null)) as T; // step results must survive serialization
			} catch (err) {
				lastError = err;
			}
		}
		this.calls.push({ name, attempts: limit + 1 });
		throw lastError;
	}
}

function github(files: Record<string, string>, overrides: Parameters<typeof mockFetch> = []) {
	return mockFetch(
		...overrides,
		on("/commits/main", () => new Response(SHA)),
		on("/git/trees/", () => json({ sha: "tree", truncated: false, tree: Object.keys(files).map((path) => ({ path, type: "blob" })) })),
		on("api.github.com/repos/acme/demo", () => json(REPO)),
		(url) => {
			const m = /raw\.githubusercontent\.com\/acme\/demo\/[0-9a-f]{40}\/(.+)$/.exec(url);
			const path = m?.[1] && decodeURIComponent(m[1]);
			return path && files[path] !== undefined ? new Response(files[path]) : undefined;
		},
	);
}

const NONCOMPLIANT = { "README.md": LONG_README, ".github/workflows/ci.yml": "steps:\n  - uses: actions/checkout@v4\n", LICENSE: "MIT" };
const COMPLIANT = {
	"README.md": LONG_README,
	".github/workflows/ci.yml": pinnedWorkflow,
	LICENSE: "MIT",
	".github/CODEOWNERS": "* @acme",
	".github/dependabot.yml": "version: 2",
	"SECURITY.md": "Report privately.",
};

function setup(files: Record<string, string>, opts: { triage?: (i: TriageInput) => Promise<Triage>; overrides?: Parameters<typeof mockFetch> } = {}) {
	const { fetch, calls } = github(files, opts.overrides);
	const progress: AuditProgress[] = [];
	const persisted: AuditReport[] = [];
	const triageInputs: TriageInput[] = [];
	const step = new FakeStep();
	const deps: PipelineDeps = {
		step,
		progress: async (p) => {
			progress.push(p);
		},
		github: new GitHubClient({ fetch }),
		triage: async (input) => {
			triageInputs.push(input);
			return opts.triage
				? opts.triage(input)
				: { summary: "Two gaps.", topFixes: [{ ruleId: "pinned-actions", title: "Pin actions", why: "Tags are mutable." }] };
		},
		persist: async (r) => {
			persisted.push(r);
		},
	};
	return { deps, step, progress, persisted, triageInputs, calls };
}

describe("runAuditPipeline: happy path", () => {
	it("runs all six steps in order and persists a triaged report", async () => {
		const t = setup(NONCOMPLIANT);
		const outcome = await runAuditPipeline(PARAMS, t.deps);

		expect(outcome.ok).toBe(true);
		expect(t.step.calls.map((c) => c.name)).toEqual(["fetch-repo-meta", "fetch-tree", "fetch-files", "evaluate-rules", "llm-triage", "persist"]);
		expect(t.persisted).toHaveLength(1);
		const report = t.persisted[0]!;
		expect(report).toMatchObject({ id: "audit-1", repo: "acme/demo", commitSha: SHA, createdAt: PARAMS.requestedAt, triageStatus: "ok" });
		expect(report.triage?.topFixes.map((f) => f.ruleId)).toEqual(["pinned-actions"]);
		expect(report.findings.find((f) => f.ruleId === "pinned-actions")?.passed).toBe(false);
	});

	it("reports running → complete progress for each step, with details", async () => {
		const t = setup(NONCOMPLIANT);
		await runAuditPipeline(PARAMS, t.deps);
		const byStep = (id: string) => t.progress.filter((p) => p.step === id).map((p) => p.status);
		for (const id of ["fetch-repo-meta", "fetch-tree", "fetch-files", "evaluate-rules", "llm-triage", "persist"]) {
			expect(byStep(id)).toEqual(["running", "complete"]);
		}
		expect(t.progress.find((p) => p.step === "fetch-tree" && p.status === "complete")?.detail).toBe("3 files");
	});

	it("sends the LLM structured findings only, never raw file contents", async () => {
		const t = setup(NONCOMPLIANT);
		await runAuditPipeline(PARAMS, t.deps);
		const sent = JSON.stringify(t.triageInputs[0]);
		expect(sent).not.toContain("This project does useful things");
		expect(sent).toContain("pinned-actions");
	});

	it("skips the LLM entirely when every rule passes", async () => {
		const t = setup(COMPLIANT);
		const outcome = await runAuditPipeline(PARAMS, t.deps);
		expect(outcome.ok && outcome.report.score).toBe(100);
		expect(t.triageInputs).toHaveLength(0);
		expect(t.progress).toContainEqual({ step: "llm-triage", status: "skipped", detail: "all rules pass" });
		expect(t.persisted[0]?.triageStatus).toBe("skipped");
	});

	it("honors exceptions passed in params", async () => {
		const t = setup(NONCOMPLIANT);
		const outcome = await runAuditPipeline(
			{ ...PARAMS, exceptions: [{ ruleId: "pinned-actions", reason: "vendored", expiresAt: "2027-03-01T00:00:00.000Z" }] },
			t.deps,
		);
		if (!outcome.ok) throw new Error("expected success");
		expect(outcome.report.findings.find((f) => f.ruleId === "pinned-actions")?.waived?.reason).toBe("vendored");
	});

	it("evaluates custom rules passed in params", async () => {
		const t = setup(COMPLIANT);
		const outcome = await runAuditPipeline(
			{ ...PARAMS, customRules: [{ id: "changelog", severity: "low", description: "CHANGELOG", kind: "file-exists", anyOf: ["CHANGELOG.md"] }] },
			t.deps,
		);
		if (!outcome.ok) throw new Error("expected success");
		expect(outcome.report.score).toBe(97);
		expect(outcome.report.findings.at(-1)?.ruleId).toBe("changelog");
	});
});

describe("runAuditPipeline: LLM failures never lose the report", () => {
	it("saves the deterministic report with triage unavailable after retries are exhausted", async () => {
		const t = setup(NONCOMPLIANT, { triage: async () => Promise.reject(new Error("Workers AI 5xx")) });
		const outcome = await runAuditPipeline(PARAMS, t.deps);
		expect(outcome.ok).toBe(true);
		expect(t.step.calls.find((c) => c.name === "llm-triage")?.attempts).toBe(3); // 1 + 2 retries
		expect(t.persisted[0]).toMatchObject({ triageStatus: "unavailable", triage: null });
		expect(t.persisted[0]?.score).toBeLessThan(100);
		expect(t.progress).toContainEqual({ step: "llm-triage", status: "error", detail: "unavailable; deterministic report still saved" });
	});

	it("drops fixes that cite rules which did not fail (the LLM cannot invent findings)", async () => {
		const t = setup(NONCOMPLIANT, {
			triage: async () => ({
				summary: "ok",
				topFixes: [
					{ ruleId: "made-up-rule", title: "x", why: "x" },
					{ ruleId: "license-present", title: "already passing", why: "x" },
					{ ruleId: "`codeowners-present`", title: "Add CODEOWNERS", why: "Reviews" },
				],
			}),
		});
		const outcome = await runAuditPipeline(PARAMS, t.deps);
		if (!outcome.ok) throw new Error("expected success");
		expect(outcome.report.triage?.topFixes.map((f) => f.ruleId)).toEqual(["codeowners-present"]);
	});
});

describe("runAuditPipeline: GitHub errors", () => {
	it("404: stops at fetch-repo-meta without retrying, with a hint", async () => {
		const t = setup(NONCOMPLIANT, { overrides: [on("api.github.com/repos/acme/demo", () => json({ message: "Not Found" }, 404))] });
		const outcome = await runAuditPipeline(PARAMS, t.deps);
		expect(outcome).toMatchObject({ ok: false, step: "fetch-repo-meta", hint: expect.stringContaining("Private repositories") });
		expect(t.step.calls).toEqual([{ name: "fetch-repo-meta", attempts: 1 }]);
		expect(t.persisted).toHaveLength(0);
		expect(t.progress.at(-1)).toMatchObject({ step: "fetch-repo-meta", status: "error" });
	});

	it("rate limit: fails fast with a GITHUB_TOKEN hint", async () => {
		const t = setup(NONCOMPLIANT, {
			overrides: [on("/git/trees/", () => json({ message: "API rate limit exceeded" }, 403, { "x-ratelimit-remaining": "0" }))],
		});
		const outcome = await runAuditPipeline(PARAMS, t.deps);
		expect(outcome).toMatchObject({ ok: false, step: "fetch-tree", hint: expect.stringContaining("GITHUB_TOKEN") });
		expect(t.step.calls.find((c) => c.name === "fetch-tree")?.attempts).toBe(1);
	});

	it("empty repository is reported clearly", async () => {
		const t = setup({}, { overrides: [on("/commits/main", () => json({ message: "Git Repository is empty." }, 409))] });
		expect(await runAuditPipeline(PARAMS, t.deps)).toMatchObject({ ok: false, step: "fetch-tree", error: "The repository is empty." });
	});

	it("transient 5xx is retried and can recover", async () => {
		let failures = 2;
		const t = setup(NONCOMPLIANT, {
			overrides: [(url) => (url.endsWith("/repos/acme/demo") ? (failures-- > 0 ? json({}, 502) : json(REPO)) : undefined)],
		});
		const outcome = await runAuditPipeline(PARAMS, t.deps);
		expect(outcome.ok).toBe(true);
		expect(t.step.calls[0]).toEqual({ name: "fetch-repo-meta", attempts: 3 });
	});

	it("persistent 5xx exhausts retries and throws (the workflow reports it automatically)", async () => {
		const t = setup(NONCOMPLIANT, { overrides: [on("api.github.com/repos/acme/demo", () => json({}, 503))] });
		await expect(runAuditPipeline(PARAMS, t.deps)).rejects.toMatchObject({ kind: "upstream" });
		expect(t.step.calls[0]).toEqual({ name: "fetch-repo-meta", attempts: 4 });
	});
});

describe("audit error encoding", () => {
	it("round-trips error and hint", () => {
		expect(decodeAuditError(encodeAuditError({ error: "Not found", hint: "Check spelling" }))).toEqual({ error: "Not found", hint: "Check spelling" });
	});
	it("turns unknown errors into a generic retryable message", () => {
		const d = decodeAuditError("Error: GitHub returned 503.");
		expect(d.error).toContain("GitHub returned 503");
		expect(d.hint).toMatch(/try again/i);
	});
});
