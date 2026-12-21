import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "vitest";
import { unified } from "unified";
import remarkMdx from "remark-mdx";
import remarkParse from "remark-parse";
import { SemanticRoot } from "../node/semantic";
import { remarkSemantic } from "../remark/semantic";
import { runSemanticCli } from "../cli/semantic";
import { EXAMPLES } from "../reference/semantic/index";

const artifact = EXAMPLES[0].artifact;
const artifactSha256 = "cada9a4be25b330ca94a01a6fedf04d4a65a9b2ac954b02ef876a9c3c850b029";
const documentSha256 = "2404be061cc6f21076d41d805cf919d7b56da7d634ce352bd0e03e9595f6628f";
const envelope = { documentVersion: 2, artifact, artifactSha256 };
const document = "docs/lesson.mdx";
const materialize = ["materialize", "--document", document, "--ordinal", "0",
	"--manifest", "review.json", "--artifact", "model.json"];
const check = ["check", "docs", "--manifest", "review.json"];
const fence = (body: string) => ["~~~thl", body, "~~~"].join("\n");

function fixture(run: (root: string, save: (name: string, text: string) => void) => void) {
	const root = mkdtempSync(join(tmpdir(), "thl-cli-"));
	const save = (name: string, text: string) => writeFileSync(join(root, name), text);
	try {
		mkdirSync(join(root, "docs"));
		save("model.json", JSON.stringify(envelope, null, 2));
		save("bare.json", JSON.stringify(artifact));
		save("docs/first.md", "<!--\n~~~thl\nhidden\n~~~\n-->\n\n" + fence(JSON.stringify(artifact)));
		save(document, ["{/*", "~~~thl", "ignored", "~~~", "*/}", "", "<Lesson>", "",
			"  ~~~thl", "  Explain factorial.", "  ~~~", "", "</Lesson>", "",
			fence(JSON.stringify(envelope))].join("\r\n"));
		run(root, save);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

function capture(root: string, ...args: string[]) {
	const out: string[] = [], err: string[] = [];
	const status = runSemanticCli([...args, "--root", root], { out: s => out.push(s), err: s => err.push(s) });
	return { status, out: out.join("\n"), err: err.join("\n") };
}

test("check buffers all successes across Markdown and MDX until the last fence passes", () => {
	fixture((root, save) => {
		const missing = capture(root, "check", "docs");
		assert.equal(missing.status, 1);
		assert.equal(missing.out, "");
		assert.match(missing.err, /THL_UNRESOLVED: docs\/lesson.mdx:9:3 thl #0/);
		assert.equal(capture(root, ...materialize).status, 0);
		const unreviewed = capture(root, ...check);
		assert.equal(unreviewed.out, "");
		assert.match(unreviewed.err, /THL_UNREVIEWED: review\.json: \/entries\/0\/review/);
		const review = JSON.parse(readFileSync(join(root, "review.json"), "utf8"));
		assert.equal(review.entries[0].review, "unreviewed");
		review.entries[0].review = "reviewed";
		save("review.json", JSON.stringify(review));
		const ok = capture(root, ...check);
		assert.equal(ok.status, 0, ok.err);
		assert.match(ok.out, /docs\/lesson.mdx:9:3 thl #0/);
		assert.match(ok.out, /checked 2 document\(s\), 3 thl block\(s\)/);
		save(document, fence("Edited prose."));
		assert.match(capture(root, ...check).err, /THL_DIGEST.*intentSha256/);
		save(document, fence("Explain factorial.") + "\n\n" + fence('{"schemaVersion":2}'));
		const late = capture(root, ...check);
		assert.equal(late.status, 1);
		assert.equal(late.out, "");
		assert.match(late.err, /THL_ARTIFACT_VERSION: docs\/lesson.mdx:5:1 thl #1: version at "\/schemaVersion" UTF-16/);
	});
});

test("malformed or qualified fences and unsafe arguments cannot produce materializations", () => {
	fixture((root, save) => {
		assert.match(capture(root, "approve", "review.json").err, /THL_USAGE/);
		assert.match(capture(root, "validate", "../outside").err, /THL_PATH/);
		assert.match(capture(root, ...materialize, "--ordinal", "1").err, /THL_USAGE/);
		assert.match(capture(root, ...materialize.slice(0, -1), "bare.json").err, /THL_ARTIFACT_VERSION/);
		for (const content of [fence("{"), "~~~thl flow\nExplain this\n~~~", "<Unclosed>"]) {
			save(document, content);
			assert.match(capture(root, ...materialize).err, /THL_SYNTAX/);
			assert.throws(() => readFileSync(join(root, "review.json")), { code: "ENOENT" });
		}
		save(document, fence('{"title":"private marker",'));
		const result = capture(root, "check", document);
		assert.match(result.err, /THL_ARTIFACT_SYNTAX/);
		assert.doesNotMatch(result.err, /private marker/);
	});
});

test("validate reports semantic categories, exact spans and separate document bindings", () => {
	fixture((root, save) => {
		const valid = capture(root, "validate", "model.json");
		assert.equal(valid.status, 0);
		assert.ok(valid.out.includes("schema=3"));
		assert.ok(valid.out.endsWith("artifactSha256=" + artifactSha256 + " documentSha256=" + documentSha256));
		assert.ok(capture(root, "validate", "bare.json").out.endsWith("documentSha256=" + artifactSha256));
		save("bad.json", '{\r\n  "schemaVersion": 2\r\n}');
		assert.match(capture(root, "validate", "bad.json").err,
			/THL_ARTIFACT_VERSION: bad.json:2:20: version at "\/schemaVersion" UTF-16 \[22,23\)/);
		save("bad.json", JSON.stringify({ ...envelope, artifactSha256: "0".repeat(64) }));
		assert.match(capture(root, "validate", "bad.json").err, /THL_DIGEST.*hash at "\/artifactSha256"/);
		save("bad.json", JSON.stringify({ ...envelope, plan: {} }));
		assert.match(capture(root, "validate", "bad.json").err, /THL_UNSUPPORTED_DOCUMENT/);
		save("bad.json", JSON.stringify({ ...artifact, steps: [{ ...artifact.steps[0], events: [
			artifact.steps[0].events[0], { ...artifact.steps[0].events[0], id: "duplicateWrite" },
		]}], claims: [] }));
		assert.match(capture(root, "validate", "bad.json").err, /THL_ARTIFACT_CONFLICT/);
	});
});

test("the private CLI runs under Node from an unrelated working directory", () => {
	const build = spawnSync(process.execPath, ["scripts/build-semantic-cli.mjs"], { encoding: "utf8", timeout: 60_000 });
	assert.equal(build.status, 0, build.stdout + build.stderr);
	const cli = resolve("node_modules/.cache/throughline-semantic/thl.mjs");
	fixture((root, save) => {
		const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args],
			{ cwd: root, encoding: "utf8", timeout: 10_000 });
		assert.match(run("validate", "model.json").stdout, /THL_OK validate model.json schema=3/);
		assert.match(run(...materialize).stdout, /THL_UNREVIEWED/);
		const rejected = run(...check);
		assert.equal(rejected.status, 1);
		assert.equal(rejected.stdout, "");
		assert.match(rejected.stderr, /THL_UNREVIEWED/);
		const reviewed = JSON.parse(readFileSync(join(root, "review.json"), "utf8"));
		reviewed.entries[0].review = "reviewed";
		save("review.json", JSON.stringify(reviewed));
		const result = run(...check);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /3 thl block/);
	});
}, 120_000);

test("the CLI and Remark resolve the same nested code nodes against the trusted filesystem", () => {
	fixture((root, save) => {
		assert.equal(capture(root, ...materialize).status, 0);
		const review = JSON.parse(readFileSync(join(root, "review.json"), "utf8"));
		review.entries[0].review = "reviewed";
		save("review.json", JSON.stringify(review));
		const host = new SemanticRoot(root).reviewedHost("review.json");
		const file = { path: join(root, document), fail(reason: string): never { throw new Error(reason); } };
		const transform = remarkSemantic({ ...host, mode: "mdx" });
		const parse = () => unified().use(remarkParse).use(remarkMdx)
			.parse(readFileSync(file.path, "utf8")) as Parameters<typeof transform>[0];
		const tree = parse();
		transform(tree, file);
		const nested = tree.children.find(node => node.name === "Lesson")!.children![0];
		assert.equal(nested.type, "mdxJsxFlowElement");
		assert.equal(nested.attributes![0].value, JSON.stringify(artifact));
		assert.deepEqual(tree.children.at(-1)!.attributes, nested.attributes);
		save("model.json", JSON.stringify({ ...envelope, artifactSha256: "0".repeat(64) }));
		const rejected = parse();
		// Parse again so the baseline keeps the parser's ESTree node prototypes.
		const original = parse();
		const before = rejected.children.find(node => node.name === "Lesson")!.children![0];
		const last = rejected.children.at(-1);
		assert.throws(() => transform(rejected, file), /THL_DIGEST.*thl #0.*artifactSha256/);
		assert.deepEqual(rejected, original);
		assert.equal(rejected.children.find(node => node.name === "Lesson")!.children![0], before);
		assert.equal(rejected.children.at(-1), last);
		const cli = capture(root, ...check);
		assert.equal(cli.out, "");
		assert.match(cli.err, /THL_DIGEST.*thl #0.*artifactSha256/);
	});
});

test("check locates a malformed reviewed envelope alongside its MDX fence", () => {
	fixture((root, save) => {
		assert.equal(capture(root, ...materialize).status, 0);
		const review = JSON.parse(readFileSync(join(root, "review.json"), "utf8"));
		review.entries[0].review = "reviewed";
		save("review.json", JSON.stringify(review));
		const bad = JSON.parse(JSON.stringify(envelope));
		bad.artifact.entities[0].origin = "undeclared";
		save("model.json", JSON.stringify(bad, null, 2).replaceAll("\n", "\r\n"));
		const direct = capture(root, "validate", "model.json");
		const result = capture(root, ...check);
		assert.equal(result.status, 1);
		assert.equal(result.out, "");
		assert.match(direct.err, /^THL_ARTIFACT_REFERENCE: model\.json:\d+:\d+: reference at "\/artifact\/entities\/0\/origin" UTF-16/);
		assert.equal(result.err, direct.err.replace("model.json:", "docs/lesson.mdx:9:3 thl #0: model.json:"));
		assert.doesNotMatch(result.err, /undeclared/);
	});
});
