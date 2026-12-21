import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { resolve } from "node:path";

const guard = registerHooks({
	resolve(specifier, context, next) {
		assert(specifier === "@0xbuff/throughline" || specifier.startsWith(".") ||
			specifier.startsWith("file:"), "Unexpected core dependency: " + specifier);
		return next(specifier, context);
	},
});
const api = await import("@0xbuff/throughline");
guard.deregister();
const { compileBytes, compileTrusted, compileDocument, SemanticError, parseManifest, resolveThlBody,
	projectInspection, projectView } = api;
assert.equal(api.ARTIFACT_SCHEMA_VERSION, 3);
await assert.rejects(import("@0xbuff/throughline/v2"), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });
const { EXAMPLES } = await import("@0xbuff/throughline/examples");
const hash = text => createHash("sha256").update(text).digest("hex");
const bytes = data => Buffer.from(JSON.stringify(data));
assert.equal(EXAMPLES.length, 4);
let frames = 0;
for (const { artifact, questions } of EXAMPLES) {
	const trace = compileTrusted(artifact);
	const wire = trace.serialize();
	assert.equal(hash(wire), trace.sha256);
	const roundTrip = compileBytes(Buffer.from(wire));
	assert.equal(roundTrip.serialize(), wire);
	assert(Object.isFrozen(trace) && Object.isFrozen(trace.artifact.steps));
	for (let i = trace.frameCount - 1; i >= 0; i--) {
		assert.equal(trace.frameIndexOf(trace.frameIdAt(i)), i);
		assert.deepEqual(roundTrip.stateAt(i), trace.stateAt(i));
		const inspection = projectInspection(trace, { frameIndex: i });
		const table = projectView(roundTrip, { frameIndex: i, kind: "state-table" });
		assert.deepEqual(table.rows.map(r => r.cell), inspection.state.map(r => r.after));
		assert.deepEqual(table.events.items, inspection.stepEvidence);
		const graph = projectView(trace, { frameIndex: i, kind: "graph" });
		assert.deepEqual(graph.nodes.map(row => row.entity.id), trace.stateAt(i).presentEntityIds);
		assert.deepEqual(graph.edges.map(row => row.relation.id), trace.stateAt(i).presentRelationIds);
		const sequence = projectView(trace, { frameIndex: i, kind: "sequence" });
		if (sequence.kind === "sequence") {
			const events = artifact.steps.slice(0, i).flatMap(step => step.events);
			assert.deepEqual(sequence.events.items.map(row => row.evidence.event.id), events.map(e => e.id));
		}
		frames++;
	}
	for (const q of questions) for (const id of q.evidenceEventIds)
		assert.equal(trace.frameOfEvent(id), artifact.steps.find(step => step.events.some(e => e.id === id)).id);
}
assert.equal(frames, 41);

// This independent model retains an earlier input after a later overwrite.
const amount = n => ({ status: "known", value: { kind: "integer", coefficient: String(n) } });
const at = { entity: "volume", path: [] };
const target = { kind: "cell", at };
const original = { frame: "@initial", target };
const output = { frame: "balance", target: { kind: "pin", event: "sum", pin: "total" } };
const artifact = {
	schemaVersion: 3, id: "reservoir", end: "complete",
	scope: { objective: "Record the balance", assumptions: ["No outflow"], omissions: [] },
	origins: [{ id: "author", kind: "authored" }],
	entities: [{ id: "volume", label: "Volume", origin: "author" }], relations: [],
	initialState: [{ entity: "volume", value: amount(12) }],
	steps: [
		{ id: "balance", label: "Add inflow", events: [{ id: "sum", originId: "author", action: {
			type: "check", op: "add", inputs: [{ pin: "stored", from: original }, { pin: "inflow", literal: amount(3) }],
			output: { pin: "total", value: amount(15) }, outcome: "ok",
		} }] },
		{ id: "record", label: "Record", events: [{ id: "save", originId: "author",
			action: { type: "write", at, value: amount(15), via: output } }] },
	],
};
const trace = compileBytes(bytes(artifact));
assert.equal(trace.valueAt(2, "volume").value.coefficient, "15");
assert.equal(trace.valueAt(1, "volume").value.coefficient, "12");
assert.equal(trace.valueOf(trace.operands("sum")[0].from).value.coefficient, "12");
assert.equal(trace.valueOf(output).value.coefficient, "15");
assert.equal(trace.links("save", "up", 0).items[0].kind, "data");
assert.equal(trace.causalEvidenceOf("save").status, "unmodeled");
assert.equal(trace.diff(0, 2).length, 1);
assert.equal(trace.history("volume")[0].eventId, "save");
const inspected = projectInspection(trace, { frameIndex: 2, eventId: "sum", target });
assert.equal(inspected.focused.inputs[0].from.occurrence.frame, "@initial");
assert.equal(inspected.focused.inputs[0].value.value.coefficient, "12");
assert.equal(inspected.selected.current.value.value.coefficient, "15");
assert.equal(inspected.focused.output.pin.artifactSha256, trace.sha256);
assert.throws(() => projectInspection({ ...trace }, { frameIndex: 2 }), SemanticError);
const invalid = structuredClone(artifact);
invalid.steps[0].events[0].action.output.value = amount(16);
assert.throws(() => compileTrusted(invalid), SemanticError);
assert.throws(() => compileBytes(bytes({ ...artifact, schemaVersion: 2 })),
	error => error instanceof SemanticError && error.issue.code === "version");
assert.throws(() => parseManifest(bytes({ version: 1, entries: [] })), SemanticError);

const { createNodeThroughlineHost, scanMarkdownFences } = await import("@0xbuff/throughline/node");
const { remarkThroughline } = await import("@0xbuff/throughline/remark");
const envelope = bytes({ documentVersion: 2, artifact, artifactSha256: trace.sha256 });
const doc = compileDocument(envelope);
assert.equal(doc.documentSha256, hash(doc.documentJson));
const document = "sample.mdx", manifestPath = "review.json";
const intent = "Explain the balance.";
const markdown = ["{(() => { throw new Error('inert') })()}", "", "~~~thl", intent, "~~~"].join("\n");
writeFileSync(document, markdown);
writeFileSync("model.json", envelope);
const cli = (expected, ...args) => {
	const result = spawnSync(process.execPath, [resolve("node_modules/@0xbuff/throughline/dist/cli/main.js"), ...args],
		{ encoding: "utf8", timeout: 10_000 });
	assert.equal(result.status, expected, result.stderr || result.stdout);
	return expected ? result.stderr : result.stdout;
};
assert.match(cli(0, "validate", "model.json"), new RegExp(doc.documentSha256));
const materialize = ["materialize", "--document", document, "--ordinal", "0",
	"--manifest", manifestPath, "--artifact", "model.json"];
assert.match(cli(0, ...materialize), /THL_UNREVIEWED/);
const check = ["check", document, "--manifest", manifestPath];
assert.match(cli(1, ...check), /THL_UNREVIEWED/);
const review = JSON.parse(readFileSync(manifestPath, "utf8"));
assert.equal(review.entries[0].intentSha256, hash(intent));
assert.equal(review.entries[0].artifactSha256, trace.sha256);
assert.equal(review.entries[0].documentSha256, doc.documentSha256);
review.entries[0].review = "reviewed"; // Explicit editorial step in this disposable fixture only.
writeFileSync(manifestPath, bytes(review));
assert.match(cli(0, ...check), /1 thl block/);
const host = createNodeThroughlineHost({ root: process.cwd(), manifestPath });
const [fence] = scanMarkdownFences(markdown, { format: "mdx" });
const binding = { ...host, document, ordinal: fence.ordinal };
assert.equal(resolveThlBody(fence.body, binding).trace.sha256, trace.sha256);
assert.throws(() => resolveThlBody(intent + "!", binding), { code: "THL_DIGEST" });
const tree = { type: "root", children: [{ type: "code", lang: "thl", value: fence.body }] };
remarkThroughline({ ...host, mode: "mdx" })(tree, { path: resolve(document), fail: assert.fail });
assert.equal(tree.children[0].attributes[0].value, trace.serialize());
assert.match(cli(0, ...materialize), /THL_UNREVIEWED/);
assert.match(cli(1, ...check), /THL_UNREVIEWED/);
console.log("Verified", frames, "reference frames and independent historical inputs, output, write and review.");
