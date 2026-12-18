import { findFirst } from "../paths";
import type { Rule } from "../types";
import { fail, noFiles, pass } from "./helpers";

const LOCKFILES = ["package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb", "bun.lock"] as const;

export const lockfilePresent: Rule = {
	id: "lockfile-present",
	severity: "medium",
	description: "If a root package.json exists, a lockfile is committed next to it.",
	rationale: "A lockfile makes installs reproducible and stops a malicious or broken transitive release from slipping in silently.",
	requiredFiles: noFiles,
	evaluate(s) {
		if (!s.paths.includes("package.json")) return pass(lockfilePresent, "No root package.json (not applicable).");
		const lock = findFirst(s.paths, LOCKFILES);
		return lock
			? pass(lockfilePresent, `${lock} found next to package.json.`, [lock])
			: fail(lockfilePresent, `package.json exists but no lockfile (${LOCKFILES.join(", ")}) was found.`, ["package.json"]);
	},
};
