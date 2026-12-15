import { basename } from "../paths";
import type { Rule } from "../types";
import { fail, pass } from "./helpers";

const MAX_DOCKERFILES = 10;
const ROOT_USERS = new Set(["root", "0"]);

export function isDockerfile(path: string): boolean {
	const name = basename(path);
	return /^(dockerfile|containerfile)(\..+)?$/i.test(name) || /\.(dockerfile|containerfile)$/i.test(name);
}

interface Instruction {
	op: string;
	args: string;
}

/** Parses a Dockerfile into instructions, joining `\` continuations and dropping comments. */
export function parseDockerfile(content: string): Instruction[] {
	const out: Instruction[] = [];
	let buffer = "";
	for (const raw of content.split(/\r?\n/)) {
		const line = raw.trim();
		if (buffer === "" && (line === "" || line.startsWith("#"))) continue;
		if (line.endsWith("\\")) {
			buffer += `${line.slice(0, -1)} `;
			continue;
		}
		const full = (buffer + line).trim();
		buffer = "";
		const m = /^(\S+)\s*(.*)$/.exec(full);
		if (m?.[1]) out.push({ op: m[1].toUpperCase(), args: (m[2] ?? "").trim() });
	}
	return out;
}

export type DockerVerdict = { ok: true; detail: string } | { ok: false; detail: string };

/** Checks the final build stage runs as a non-root user. */
export function checkFinalStageUser(content: string): DockerVerdict {
	const instructions = parseDockerfile(content);
	let lastFrom = -1;
	instructions.forEach((ins, i) => {
		if (ins.op === "FROM") lastFrom = i;
	});
	if (lastFrom === -1) return { ok: false, detail: "no FROM instruction" };

	const finalStage = instructions.slice(lastFrom);
	const image = finalStage[0]?.args.split(/\s+/).find((t) => !t.startsWith("--")) ?? "";
	const users = finalStage.filter((i) => i.op === "USER");
	const lastUser = users[users.length - 1];

	if (!lastUser) {
		// Distroless-style images (e.g. gcr.io/distroless/static:nonroot) default to a non-root user.
		if (/nonroot/i.test(image)) return { ok: true, detail: `final stage image ${image} runs as non-root by default` };
		return { ok: false, detail: `final stage (FROM ${image}) has no USER instruction, so it runs as root` };
	}
	const user = (lastUser.args.split(/\s+/)[0] ?? "").split(":")[0] ?? "";
	if (user === "" || ROOT_USERS.has(user.toLowerCase())) {
		return { ok: false, detail: `final stage sets USER ${lastUser.args}` };
	}
	return { ok: true, detail: `final stage runs as USER ${lastUser.args}` };
}

export const dockerfileNonroot: Rule = {
	id: "dockerfile-nonroot",
	severity: "high",
	description: "If a Dockerfile exists, its final stage sets a non-root USER.",
	rationale: "A container running as root turns any app compromise into root inside the container, so a breakout is much easier.",
	requiredFiles: (paths) => paths.filter(isDockerfile).slice(0, MAX_DOCKERFILES),
	evaluate(s) {
		const dockerfiles = s.paths.filter(isDockerfile).slice(0, MAX_DOCKERFILES);
		if (dockerfiles.length === 0) return pass(dockerfileNonroot, "No Dockerfile (not applicable).");
		const failures: string[] = [];
		const passes: string[] = [];
		for (const path of dockerfiles) {
			const content = s.files[path];
			if (content === undefined) {
				failures.push(`${path}: could not be read`);
				continue;
			}
			const verdict = checkFinalStageUser(content);
			(verdict.ok ? passes : failures).push(`${path}: ${verdict.detail}`);
		}
		return failures.length > 0
			? fail(dockerfileNonroot, `${failures.length} of ${dockerfiles.length} Dockerfile(s) run as root in the final stage.`, failures)
			: pass(dockerfileNonroot, `All ${dockerfiles.length} Dockerfile(s) run as a non-root user.`, passes);
	},
};
