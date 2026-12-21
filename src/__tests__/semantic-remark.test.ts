import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "vitest";
import { EXAMPLES } from "../reference/semantic/index";
import { remarkSemantic } from "../remark/semantic";
import { parseManifest } from "../v3/authoring";

const artifact = EXAMPLES[0].artifact;
const artifactSha256 = "cada9a4be25b330ca94a01a6fedf04d4a65a9b2ac954b02ef876a9c3c850b029";
const documentSha256 = "2404be061cc6f21076d41d805cf919d7b56da7d634ce352bd0e03e9595f6628f";
const envelope = { documentVersion: 2, artifact, artifactSha256 };
const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
const body = "Explain the recursive case.";
const manifest = parseManifest(bytes({ version: 2, entries: [{
	document: "guide.mdx", ordinal: 1, documentPath: "one.json", artifactSha256, documentSha256,
	intentSha256: createHash("sha256").update(body).digest("hex"), review: "reviewed",
}] }));
const file = {
	path: "/private/guide.mdx",
	fail(message: string, info?: { place?: { line: number; column: number }; ruleId?: string }): never {
		throw Object.assign(new Error(message), { rule: info?.ruleId, ...info?.place });
	},
};
type Tree = Parameters<ReturnType<typeof remarkSemantic>>[0];
const code = (value: string, line: number) =>
	({ type: "code", lang: "thl", value, position: { start: { line, column: 3 } } });
const tree = (last: string): Tree => ({ type: "root", children: [
	{ type: "code", lang: "js", value: "unrelated" },
	{ type: "blockquote", children: [code(JSON.stringify(envelope), 5), code(last, 11)] },
] });

test("both modes use ordered reviewed evidence and only MDX replaces the original nodes", () => {
	for (const mode of ["validate", "mdx"] as const) {
		const paths: string[] = [];
		const model = tree(body);
		const original = structuredClone(model);
		const transform = remarkSemantic({ mode, manifest,
			documentForFile(path) { paths.push(path); return "guide.mdx"; },
			loadDocument(path) { paths.push(path); return bytes(envelope); },
		});
		transform(model, file);
		assert.deepEqual(paths, [file.path, "one.json"]);
		if (mode === "validate") assert.deepEqual(model, original);
		else {
			assert.deepEqual(model.children[0], original.children[0]);
			for (const [i, node] of model.children[1].children!.entries()) {
				assert.equal(node.type, "mdxJsxFlowElement");
				assert.equal(node.name, "ThroughlineEmbed");
				assert.deepEqual(node.position, original.children[1].children![i].position);
				assert.deepEqual(node.attributes, [{ type: "mdxJsxAttribute", name: "artifactJson",
					value: JSON.stringify(artifact) }]);
			}
		}
	}
});

test("late errors leave nested trees intact and do not leak loader or VFile details", () => {
	for (const [last, rule] of [
		['{"schemaVersion":2}', "THL_ARTIFACT_VERSION"], ["{", "THL_ARTIFACT_SYNTAX"],
		[body + " ", "THL_DIGEST"], [body, "THL_LOADER"],
	]) {
		let loads = 0;
		const transform = remarkSemantic({ mode: "mdx", manifest, documentForFile: () => "guide.mdx",
			loadDocument() { loads++; throw new Error("sensitive data"); } });
		const model = tree(last);
		const original = structuredClone(model);
		assert.throws(() => transform(model, file), (error: unknown) => {
			assert.ok(error instanceof Error);
			assert.equal(Reflect.get(error, "rule"), rule);
			assert.equal(Reflect.get(error, "line"), 11);
			assert.equal(Reflect.get(error, "column"), 3);
			assert.match(error.message, /thl #1/);
			assert.doesNotMatch(error.message, /sensitive data|private/);
			return true;
		});
		assert.equal(loads, last === body ? 1 : 0);
		assert.deepEqual(model, original);
	}
});

test("literal MDX content never becomes an expression, and inline JSON bypasses path mapping", () => {
	const title = '<Widget onClick={call()}> {x} & "text"';
	const model: Tree = { type: "root", children: [code(JSON.stringify({ ...artifact, title }), 1)] };
	let touched = false;
	remarkSemantic({ mode: "mdx", componentName: "Model", manifest,
		documentForFile() { touched = true; return "guide.mdx"; },
		loadDocument() { touched = true; return bytes(envelope); },
	})(model, file);
	assert.equal(touched, false);
	const node = model.children[0];
	assert.equal(node.name, "Model");
	assert.equal(node.attributes!.length, 1);
	assert.equal(node.attributes![0].type, "mdxJsxAttribute");
	assert.equal(JSON.parse(node.attributes![0].value).title, title);
	assert.throws(() => remarkSemantic({ mode: "mdx", componentName: "Model.bad" }), TypeError);
});

test("an immutable last branch cannot leave an earlier MDX node transformed", () => {
	const text = JSON.stringify(artifact);
	const model: Tree = { type: "root", children: [code(text, 1),
		{ type: "blockquote", children: Object.freeze([code(text, 5)]) }] };
	const original = structuredClone(model);
	assert.throws(() => remarkSemantic({ mode: "mdx" })(model, file), /THL_SYNTAX.*writable/);
	assert.deepEqual(model, original);
});
