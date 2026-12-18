import { byteLength } from "../paths";
import type { Rule } from "../types";
import { fail, pass } from "./helpers";

const MIN_BYTES = 300;
const README = /^readme(\.(md|markdown|rst|txt|adoc))?$/i;

const findReadme = (paths: string[]) => paths.find((p) => README.test(p));

export const readmePresent: Rule = {
	id: "readme-present",
	severity: "low",
	description: `A README exists in the repo root and is over ${MIN_BYTES} bytes.`,
	rationale: "A README is the entry point for new contributors and users; a stub is barely better than none.",
	requiredFiles: (paths) => {
		const readme = findReadme(paths);
		return readme ? [readme] : [];
	},
	evaluate(s) {
		const readme = findReadme(s.paths);
		if (!readme) return fail(readmePresent, "No README found in the repository root.");
		const content = s.files[readme];
		if (content === undefined) return fail(readmePresent, `${readme} exists but its contents could not be read.`, [readme]);
		const size = byteLength(content);
		if (size <= MIN_BYTES) {
			return fail(readmePresent, `${readme} is only ${size} bytes (needs more than ${MIN_BYTES}).`, [readme]);
		}
		return pass(readmePresent, `${readme} found (${size} bytes).`, [readme]);
	},
};
