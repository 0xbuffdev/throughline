import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { DocumentAuthoringBudget } from "../host/limits";
import { SemanticRoot, WireFileError } from "../node/semantic";
import { EXAMPLES } from "../reference/semantic/index";
import { AuthoringError, resolveThlBody } from "../v3/authoring";

const artifact = EXAMPLES[0].artifact;
const artifactSha256 = "cada9a4be25b330ca94a01a6fedf04d4a65a9b2ac954b02ef876a9c3c850b029";
const documentSha256 = "2404be061cc6f21076d41d805cf919d7b56da7d634ce352bd0e03e9595f6628f";
const envelope = { documentVersion: 2, artifact, artifactSha256 };
const prompt = "Follow the returns.\r\nKeep this space. ";
const document = "chapter.mdx";
const model = "model.json";
const manifest = "manifest.json";
function fixture(check: (root: SemanticRoot, path: (name: string) => string) => void) {
	const directory = mkdtempSync(join(tmpdir(), "thl-files-"));
	const path = (name: string) => join(directory, name);
	try {
		writeFileSync(path(model), JSON.stringify(envelope, null, 2));
		writeFileSync(path(document), "~~~thl\n" + prompt + "\n~~~");
		check(new SemanticRoot(directory), path);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}

test("the filesystem preserves wire bytes, original offsets and independent hashes", () => {
	fixture((root, path) => {
		assert.equal(root.validate(model).documentSha256, documentSha256);
		writeFileSync(path(model), JSON.stringify(artifact));
		assert.equal(root.validate(model).documentSha256, artifactSha256);
		for (const bad of [Buffer.from("\ufeff" + JSON.stringify(artifact)), Buffer.from([255])]) {
			writeFileSync(path(model), bad);
			assert.throws(() => root.validate(model), (error: unknown) =>
				error instanceof WireFileError && error.issue.code === "syntax");
		}
		writeFileSync(path(model), '{\r\n  "schemaVersion": 2\r\n}');
		assert.throws(() => root.validate(model), (error: unknown) =>
			error instanceof WireFileError && error.issue.pointer === "/schemaVersion" &&
			error.issue.code === "version" && error.point === ":2:20");
	});
});

test("drafts can coexist, but only separately reviewed manifests resolve", () => {
	fixture((root, path) => {
		const save = (ordinal: number) => root.materialize(document, ordinal, prompt, model, manifest);
		save(1);
		save(0);
		const edits = JSON.parse(root.read(manifest));
		assert.equal(edits.version, 2);
		assert.deepEqual(edits.entries.map((e: { ordinal: number }) => e.ordinal), [0, 1]);
		for (const [ordinal, entry] of edits.entries.entries()) {
			assert.deepEqual(entry, { document, ordinal, documentPath: model, documentSha256, artifactSha256,
				intentSha256: createHash("sha256").update(prompt.replace("\r\n", "\n")).digest("hex"),
				review: "unreviewed" });
		}
		assert.throws(() => root.reviewedHost(manifest), /THL_UNREVIEWED/);
		for (const entry of edits.entries) entry.review = "reviewed";
		writeFileSync(path(manifest), JSON.stringify(edits));
		const host = root.reviewedHost(manifest);
		const context = { ...host, document: host.documentForFile(path(document)), ordinal: 1 };
		assert.equal(resolveThlBody(prompt, context).documentSha256, documentSha256);
		assert.throws(() => resolveThlBody(prompt.trimEnd(), context), /THL_DIGEST/);
		save(1);
		assert.deepEqual(JSON.parse(root.read(manifest)).entries.map((e: { review: string }) => e.review),
			["reviewed", "unreviewed"]);
		assert.throws(() => root.reviewedHost(manifest), /THL_UNREVIEWED/);
	});
});

test("failed authoring never overwrites a source, old manifest or existing draft", () => {
	fixture((root, path) => {
		const original = readFileSync(path(document));
		const save = () => root.materialize(document, 0, prompt, model, manifest);
		assert.throws(() => root.materialize(document, 0, prompt, model, document), /THL_PATH/);
		assert.deepEqual(readFileSync(path(document)), original);
		assert.throws(() => root.materialize(document, 0, "{", "missing.json", manifest), /THL_SYNTAX/);
		for (const bad of ['{"version":1,"entries":[]}', '{"version":2,"entries":[],"entries":[]}']) {
			writeFileSync(path(manifest), bad);
			assert.throws(save, WireFileError);
			assert.equal(root.read(manifest), bad);
		}
		rmSync(path(manifest));
		save();
		const previous = root.read(manifest);
		for (const invalid of [artifact, { ...envelope, artifactSha256: "0".repeat(64) }]) {
			writeFileSync(path(model), JSON.stringify(invalid));
			assert.throws(save, WireFileError);
			assert.equal(root.read(manifest), previous);
		}
	});
});

test("the trusted host rejects traversal and symlinks on reads and manifest writes", () => {
	fixture((root, path) => {
		for (const name of ["../model.json", path(model), "a%2fmodel.json", "x\\model.json"])
			assert.throws(() => root.validate(name), /THL_PATH/);
		if (process.platform === "win32") return;
		mkdirSync(path("target"));
		symlinkSync(path("target"), path("alias"), "dir");
		symlinkSync(path(model), path("link.json"));
		assert.throws(() => root.validate("link.json"), /THL_PATH/);
		assert.throws(() => root.materialize(document, 0, prompt, model, "alias/manifest.json"), /THL_PATH/);
		assert.throws(() => root.walkMarkdown("."), /THL_PATH/);
	});
});

test("budget counts the complete envelope independently for loaded and canonical bytes", () => {
	fixture((root, path) => {
		root.materialize(document, 0, prompt, model, manifest);
		const draft = JSON.parse(root.read(manifest));
		draft.entries[0].review = "reviewed";
		writeFileSync(path(manifest), JSON.stringify(draft));
		const host = { ...root.reviewedHost(manifest), document, ordinal: 0 };
		const compiled = root.validate(model);
		const limit = 32 * 1024 * 1024;
		for (const kind of ["raw", "canonical"]) {
			const budget = new DocumentAuthoringBudget();
			if (kind === "raw") budget.documentBytes(limit - readFileSync(path(model)).length);
			else budget.artifact("x".repeat(limit - Buffer.byteLength(compiled.documentJson)));
			assert.equal(resolveThlBody(prompt, host, budget).documentSha256, documentSha256);
			assert.throws(() => resolveThlBody(prompt, host, budget), /THL_LIMIT/);
		}
		rmSync(path(model));
		assert.throws(() => resolveThlBody(prompt, host), (e: unknown) =>
			e instanceof AuthoringError && e.message === "THL_LOADER");
	});
});

test("reviewed envelopes retain the same file, coordinates and UTF-16 span as direct validation", () => {
	fixture((root, path) => {
		root.materialize(document, 0, prompt, model, manifest);
		const review = JSON.parse(root.read(manifest));
		review.entries[0].review = "reviewed";
		writeFileSync(path(manifest), JSON.stringify(review));
		const host = root.reviewedHost(manifest);
		const bad = JSON.parse(JSON.stringify(envelope));
		bad.artifact.entities[0].origin = "undeclared";
		const source = JSON.stringify(bad, null, 2).replaceAll("\n", "\r\n");
		writeFileSync(path(model), source);
		const start = source.indexOf('"undeclared"');
		const point = ":" + source.slice(0, start).split("\n").length + ":" + (start - source.lastIndexOf("\n", start));
		let loads = 0;
		const context = { ...host, document, ordinal: 0, loadDocument(file: string) {
			loads++;
			return host.loadDocument(file);
		} };
		for (const read of [() => root.validate(model), () => resolveThlBody(prompt, context)]) {
			assert.throws(read, (error: unknown) => {
				assert.ok(error instanceof WireFileError);
				assert.equal(error.file, model);
				assert.equal(error.point, point);
				assert.equal(error.issue.pointer, "/artifact/entities/0/origin");
				assert.equal(error.issue.start, start);
				assert.equal(source.slice(start, error.issue.end), '"undeclared"');
				return true;
			});
		}
		assert.equal(loads, 1);
	});
});
