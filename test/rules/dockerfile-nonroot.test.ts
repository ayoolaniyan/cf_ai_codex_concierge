import { describe, expect, it } from "vitest";
import { checkFinalStageUser, dockerfileNonroot, isDockerfile, parseDockerfile } from "../../src/codex/rules/dockerfile-nonroot";
import { snap } from "../fixtures";

describe("dockerfile-nonroot: detection and parsing", () => {
	it.each(["Dockerfile", "api/Dockerfile", "Dockerfile.prod", "web.dockerfile", "Containerfile"])("detects %s", (p) => {
		expect(isDockerfile(p)).toBe(true);
	});
	it.each(["docker-compose.yml", "docs/dockerfile-guide.md", ".dockerignore"])("ignores %s", (p) => {
		expect(isDockerfile(p)).toBe(false);
	});
	it("joins continuations and drops comments", () => {
		const ins = parseDockerfile("# syntax=docker/dockerfile:1\nFROM node:22\nRUN apt-get update \\\n  && apt-get install -y curl\n# USER app\n");
		expect(ins.map((i) => i.op)).toEqual(["FROM", "RUN"]);
		expect(ins[1]?.args).toContain("apt-get install");
	});
});

describe("dockerfile-nonroot: final stage", () => {
	it("passes a single stage with a non-root USER", () => {
		expect(checkFinalStageUser("FROM node:22\nUSER node\n").ok).toBe(true);
	});
	it("fails without any USER", () => {
		expect(checkFinalStageUser("FROM node:22\nCMD node index.js\n")).toMatchObject({ ok: false });
	});
	it.each(["USER root", "USER 0", "USER root:root", "USER 0:0"])("fails for %s", (user) => {
		expect(checkFinalStageUser(`FROM node:22\n${user}\n`).ok).toBe(false);
	});
	it("uses the LAST USER in the final stage", () => {
		expect(checkFinalStageUser("FROM node:22\nUSER app\nRUN x\nUSER root\n").ok).toBe(false);
		expect(checkFinalStageUser("FROM node:22\nUSER root\nRUN x\nUSER 10001:10001\n").ok).toBe(true);
	});
	it("multi-stage: a non-root USER in the build stage does not count", () => {
		const df = "FROM node:22 AS build\nUSER node\nRUN npm ci\n\nFROM node:22-slim\nCOPY --from=build /app /app\nCMD node /app\n";
		expect(checkFinalStageUser(df).ok).toBe(false);
	});
	it("multi-stage: a root build stage is fine when the final stage drops privileges", () => {
		const df = "FROM golang:1.23 AS build\nUSER root\nRUN go build\nFROM alpine:3.20\nCOPY --from=build /bin/app /app\nUSER 65532\n";
		expect(checkFinalStageUser(df).ok).toBe(true);
	});
	it("accepts distroless :nonroot images without USER", () => {
		expect(checkFinalStageUser("FROM golang AS b\nFROM --platform=linux/amd64 gcr.io/distroless/static:nonroot\n").ok).toBe(true);
	});
	it("fails a file with no FROM", () => {
		expect(checkFinalStageUser("RUN echo hi\n").ok).toBe(false);
	});
});

describe("dockerfile-nonroot rule", () => {
	it("is not applicable without Dockerfiles", () => {
		expect(dockerfileNonroot.evaluate(snap({}, ["README.md"])).passed).toBe(true);
	});
	it("passes when every Dockerfile drops root", () => {
		expect(dockerfileNonroot.evaluate(snap({ Dockerfile: "FROM node\nUSER node\n" })).passed).toBe(true);
	});
	it("fails as high severity, naming the offending file", () => {
		const f = dockerfileNonroot.evaluate(snap({ Dockerfile: "FROM node\nUSER node\n", "worker/Dockerfile": "FROM python:3.12\n" }));
		expect(f).toMatchObject({ passed: false, severity: "high" });
		expect(f.evidence?.[0]).toMatch(/^worker\/Dockerfile:/);
	});
	it("requests Dockerfile contents", () => {
		expect(dockerfileNonroot.requiredFiles(["Dockerfile", "src/a.ts"])).toEqual(["Dockerfile"]);
	});
});
