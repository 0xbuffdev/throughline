import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "vitest";
import { DocumentAuthoringBudget } from "../host/limits";
import { EXAMPLES } from "../reference/semantic/index";
import { known, list, seed } from "../reference/semantic/facts";
import { AuthoringError, parseManifest, resolveThlBody, type Host } from "../v3/authoring";
import { compileDocument } from "../v3/compiler";
import { SemanticError } from "../v3/issue";

const artifact = EXAMPLES[0].artifact;
const artifactSha256 = "cada9a4be25b330ca94a01a6fedf04d4a65a9b2ac954b02ef876a9c3c850b029";
const documentSha256 = "2404be061cc6f21076d41d805cf919d7b56da7d634ce352bd0e03e9595f6628f";
const envelope = { documentVersion: 2, artifact, artifactSha256 };
const body = "  Explain the base case.\nTrace the return values. 🧮\n";
const entry = {
	document: "guide/recursion.mdx", ordinal: 1,
	intentSha256: createHash("sha256").update(body).digest("hex"),
	documentPath: "models/factorial.json", documentSha256, artifactSha256, review: "reviewed",
};
const stale = "0".repeat(64);
const encode = (text: string) => new TextEncoder().encode(text);
const bytes = (value: unknown) => encode(JSON.stringify(value));
const manifest = (...entries: unknown[]) => parseManifest(bytes({ version: 2, entries }));
const semantic = (code: string, pointer?: string) => (error: unknown) =>
	error instanceof SemanticError && error.issue.code === code &&
	(pointer === undefined || error.issue.pointer === pointer);
const authoring = (code: string, pointer?: string) => (error: unknown) =>
	error instanceof AuthoringError && error.code === code &&
	(pointer === undefined || error.pointer === pointer);

function host(overrides: Partial<Host> = {}): Host {
	return {
		document: entry.document, ordinal: entry.ordinal, manifest: manifest(entry),
		loadDocument: () => bytes(envelope), ...overrides,
	};
}

test("bare and wrapped inline JSON compile the same trace and bind distinct canonical bytes", () => {
	const bare = resolveThlBody(JSON.stringify(artifact));
	const wrapped = resolveThlBody(" \n" + JSON.stringify(envelope, null, 2) + "\n");
	assert.equal(bare.documentSha256, artifactSha256);
	assert.equal(wrapped.documentSha256, documentSha256);
	assert.equal(wrapped.trace.sha256, artifactSha256);
	assert.equal(wrapped.trace.serialize(), bare.trace.serialize());
	assert.ok(Object.isFrozen(wrapped));
});

test("JSON never falls through to prose resolution or silently loses a plan", () => {
	let calls = 0;
	const source = host({ loadDocument() { calls++; return bytes(envelope); } });
	const read = (value: unknown) => resolveThlBody(JSON.stringify(value), source);
	assert.throws(() => resolveThlBody(" \n{", source), semantic("syntax"));
	assert.throws(() => resolveThlBody('{"a":1,"\\u0061":2}', source), semantic("syntax", "/a"));
	assert.throws(() => read({ ...artifact, schemaVersion: 2 }), semantic("version", "/schemaVersion"));
	assert.throws(() => read({ ...envelope, documentVersion: 1 }), semantic("version", "/documentVersion"));
	assert.throws(() => read({ ...envelope, "a/b~": true }), semantic("shape", "/a~1b~0"));
	assert.throws(() => read({ ...envelope, plan: {} }), semantic("unsupported", "/plan"));
	assert.throws(() => read({ comparisonVersion: 1 }), semantic("unsupported", "/comparisonVersion"));
	assert.equal(calls, 0);
});

test("child diagnostics precede envelope hash checks and point into the original document", () => {
	const text = JSON.stringify({ ...envelope, artifact: { ...artifact, title: "🧮", schemaVersion: 2 },
		artifactSha256: stale }, null, 2);
	assert.throws(() => compileDocument(encode(text)), (error: unknown) => {
		assert.ok(error instanceof SemanticError);
		const { code, pointer, start, end } = error.issue;
		assert.equal(code, "version");
		assert.equal(pointer, "/artifact/schemaVersion");
		assert.equal(start, text.indexOf('"schemaVersion": 2') + '"schemaVersion": '.length);
		assert.equal(text.slice(start, end), "2");
		return true;
	});
});

test("reviewed entries bind the exact document and ordinal, normalizing line endings only", () => {
	const paths: string[] = [];
	const reviewed = manifest({ ...entry, ordinal: 0, documentPath: "other.json" },
		{ ...entry, document: "another.md", documentPath: "another.json" }, entry);
	assert.ok(Object.isFrozen(reviewed) && Object.isFrozen(reviewed.entries) && Object.isFrozen(reviewed.entries[2]));
	const source = host({ manifest: reviewed, loadDocument(path) {
		paths.push(path);
		return encode(JSON.stringify(envelope, null, 4));
	} });
	for (const ending of ["\n", "\r", "\r\n"]) {
		const result = resolveThlBody(body.replaceAll("\n", ending), source);
		assert.equal(result.documentSha256, documentSha256);
		assert.equal(result.trace.sha256, artifactSha256);
	}
	assert.deepEqual(paths, Array(3).fill(entry.documentPath));
});

test("unresolved, forged and stale prose bindings cannot trigger any loader", () => {
	let calls = 0;
	const source = host({ loadDocument() { calls++; return bytes(envelope); } });
	assert.throws(() => resolveThlBody(body), authoring("THL_UNRESOLVED"));
	for (const change of [{ ordinal: 0 }, { document: "guide/Recursion.mdx" }])
		assert.throws(() => resolveThlBody(body, { ...source, ...change }), authoring("THL_UNRESOLVED"));
	assert.throws(() => resolveThlBody(body, { ...source, manifest: { ...source.manifest } }), authoring("THL_MANIFEST"));
	for (const changed of [body.trimStart(), body.trimEnd(), body + " "])
		assert.throws(() => resolveThlBody(changed, source), authoring("THL_DIGEST", "/entries/0/intentSha256"));
	assert.throws(() => resolveThlBody(" \n", source), authoring("THL_EMPTY"));
	assert.throws(() => resolveThlBody("\ud800", source), authoring("THL_UNICODE"));
	assert.throws(() => resolveThlBody("x".repeat(262_145), source), authoring("THL_INTENT_LIMIT"));
	assert.equal(calls, 0);
});

test("closed manifest records reject unreviewed, obsolete, duplicate and malformed bindings", () => {
	assert.throws(() => parseManifest(bytes({ version: 1, entries: [] })), semantic("version", "/version"));
	assert.throws(() => manifest({ ...entry, artifactPath: "old.json" }), semantic("shape", "/entries/0/artifactPath"));
	assert.throws(() => manifest({ ...entry, documentPath: undefined }), semantic("shape", "/entries/0/documentPath"));
	assert.throws(() => manifest({ ...entry, review: "unreviewed" }), authoring("THL_UNREVIEWED"));
	assert.throws(() => manifest(entry, { ...entry, documentPath: "else.json" }), semantic("duplicate", "/entries/1/ordinal"));
	for (const field of ["intentSha256", "documentSha256", "artifactSha256"])
		assert.throws(() => manifest({ ...entry, [field]: "A".repeat(64) }), semantic("shape", "/entries/0/" + field));
	for (const ordinal of [-1, 0.5, "1"])
		assert.throws(() => manifest({ ...entry, ordinal }), authoring("THL_MANIFEST", "/entries/0/ordinal"));
});

test("validate both locators before asking a host to open a relative document", () => {
	for (const path of ["", "/a", "../a", "a/../b", "./b", "a//b", "a/", "C:/a", "a\\b",
		"https://example.org", "%2e%2e/file", "a\u0000b", "x".repeat(4097)]) {
		for (const field of ["document", "documentPath"])
			assert.throws(() => manifest({ ...entry, [field]: path }), authoring("THL_PATH", "/entries/0/" + field));
	}
	assert.throws(() => resolveThlBody(body, host({ document: "../guide.mdx" })), authoring("THL_PATH", "/document"));
});

test("sidecars require one envelope and independently validate each digest", () => {
	const read = (value: unknown) => resolveThlBody(body, host({ loadDocument: () => bytes(value) }));
	assert.throws(() => read(artifact), semantic("version", "/documentVersion"));
	assert.throws(() => read({ ...envelope, artifactSha256: stale }), semantic("hash", "/artifactSha256"));
	for (const field of ["artifactSha256", "documentSha256"]) {
		const source = host({ manifest: manifest({ ...entry, [field]: stale }) });
		assert.throws(() => resolveThlBody(body, source), authoring("THL_DIGEST", "/entries/0/" + field));
	}
	const bad = host({ loadDocument() { throw new Error("host details"); } });
	assert.throws(() => resolveThlBody(body, bad), authoring("THL_LOADER"));
});

test("an embedded artifact keeps its own depth limit regardless of wrapper key order", () => {
	let value = known(0);
	for (let i = 0; i < 9; i++) value = list(value);
	const model = { ...artifact, initialState: [seed("stack", value), ...artifact.initialState.slice(1)] };
	const digest = compileDocument(bytes(model)).trace.sha256;
	const first = { artifact: model, artifactSha256: digest, documentVersion: 2 };
	assert.equal(compileDocument(bytes(first)).trace.sha256, digest);
	assert.equal(compileDocument(bytes({ ...envelope, artifact: model, artifactSha256: digest })).trace.sha256, digest);
	const deeper = { ...model, initialState: [seed("stack", list(value)), ...model.initialState.slice(1)] };
	assert.throws(() => compileDocument(bytes(deeper)), semantic("limit"));
	assert.throws(() => compileDocument(bytes({ ...first, artifact: deeper })), semantic("limit"));
});

test("a loader cannot alter the aggregate accounting through a shadow byteLength", () => {
	const data = bytes(envelope);
	const budget = new DocumentAuthoringBudget();
	budget.documentBytes(32 * 1024 * 1024 - data.byteLength);
	let reads = 0;
	Object.defineProperty(data, "byteLength", { get() { reads++; return 0; } });
	const source = host({ loadDocument: () => data });
	assert.equal(resolveThlBody(body, source, budget).documentSha256, documentSha256);
	assert.throws(() => resolveThlBody(body, source, budget), /THL_LIMIT/);
	assert.equal(reads, 0);
});
