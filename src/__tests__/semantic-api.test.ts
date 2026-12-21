import assert from "node:assert/strict";
import { test } from "vitest";
import { EXAMPLES } from "../reference/semantic/index";
import {
	ARTIFACT_SCHEMA_VERSION, compileBytes, compileDocument, compileTrusted, resolveThlBody, SemanticError,
	type Artifact, type Inspection, type Page, type Occurrence,
} from "../v3/index";

const encode = (data: unknown) => new TextEncoder().encode(JSON.stringify(data));

test("frame indices, authored step IDs and event IDs agree at every committed boundary", () => {
	for (const { artifact } of EXAMPLES) {
		const trace: Inspection = compileBytes(encode(artifact));
		assert.equal(trace.frameIdAt(0), "@initial");
		assert.equal(trace.frameIndexOf("@initial"), 0);
		assert.equal(trace.frameCount, artifact.steps.length + 1);
		for (let i = artifact.steps.length; i > 0; i--) {
			const step = artifact.steps[i - 1];
			assert.equal(trace.frameIdAt(i), step.id);
			assert.equal(trace.frameIndexOf(step.id), i);
			for (const event of step.events) {
				assert.equal(trace.frameOfEvent(event.id), step.id);
				const hits: Page<Occurrence> = trace.occurrences({ kind: "event", id: event.id }, 0);
				assert.equal(hits.items[0].frame, trace.frameOfEvent(event.id));
			}
		}
	}
});

test("a static artifact exposes one boundary and no artificial event or chapter", () => {
	const artifact: Artifact = {
		schemaVersion: ARTIFACT_SCHEMA_VERSION, id: "still",
		scope: { objective: "Show an empty field", assumptions: [], omissions: [] },
		origins: [{ id: "author", kind: "authored" }],
		entities: [{ id: "field", label: "Field", origin: "author" }], relations: [],
		initialState: [{ entity: "field", value: { status: "known", value: null } }],
		steps: [], end: "static",
	};
	const trace = compileTrusted(artifact);
	assert.equal(trace.frameCount, 1);
	assert.equal(trace.chapterOf(trace.frameIdAt(0)), null);
	assert.deepEqual(trace.eventsFor("field"), []);
	assert.deepEqual({ ...trace.valueAt(0, "field") }, { status: "known", value: null });
	for (const index of [-1, -0, 0.5, 1, Infinity, NaN])
		assert.throws(() => trace.frameIdAt(index), SemanticError);
	assert.throws(() => trace.frameIndexOf("missing"), SemanticError);
	assert.throws(() => trace.frameOfEvent("@initial"), SemanticError);
});

test("the byte, builder, document and fence boundaries reject previous artifact versions", () => {
	const artifact = { ...EXAMPLES[0].artifact, schemaVersion: 2 };
	for (const read of [
		() => compileBytes(encode(artifact)), () => compileTrusted(artifact),
		() => compileDocument(encode(artifact)), () => resolveThlBody(JSON.stringify(artifact)),
	]) assert.throws(read, (error: unknown) => error instanceof SemanticError &&
		error.issue.code === "version" && error.issue.pointer === "/schemaVersion");
});
