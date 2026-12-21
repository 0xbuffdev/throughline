import assert from "node:assert/strict";
import { test } from "vitest";
import { bindingsTrace } from "../reference/semantic/witnesses/bindings.js";
import { callsTrace } from "../reference/semantic/witnesses/calls.js";
import { carryTrace } from "../reference/semantic/witnesses/carry.js";
import { productsTrace } from "../reference/semantic/witnesses/products.js";
import { compileBytes, compileTrusted } from "../v3/compiler.js";
import type { Artifact, Path } from "../v3/model.js";

function inspect(input: Artifact) {
	const trace = compileTrusted(input);
	const replay = compileBytes(new TextEncoder().encode(trace.serialize()));
	assert.equal(replay.sha256, trace.sha256);
	const result = (id: string) => structuredClone(replay.result(id)?.value);
	const dependencies = (id: string) => replay.dependenciesOf(id).map(e => e.id);
	const inputs = (id: string) => replay.operands(id).map(input => {
		assert.ok("from" in input);
		return [input.from.frame, input.from.producer, structuredClone(replay.valueOf(input.from))];
	});
	const cell = (frame: string, entity: string, ...path: Path) =>
		structuredClone(replay.valueOf({ frame, target: { kind: "cell", at: { entity, path } } }));
	return { ...replay, resultCell: result, dependencies, inputs, cell };
}
const known = (value: unknown) => ({ status: "known", value });
const exact = (n: number) => known({ kind: "integer", coefficient: String(n) });

test("VF-01 stores every full-adder result and carries the precise prior write", () => {
	for (const a of [0, 1] as const) for (const b of [0, 1] as const) for (const c of [0, 1] as const) {
		const t = inspect(carryTrace([a], [b], c));
		assert.deepEqual(t.cell("store0", "sum", 0), known((a + b + c) % 2));
		assert.deepEqual(t.cell("store0", "carry"), known(Math.floor((a + b + c) / 2)));
		assert.deepEqual(t.dependencies("carryOut0"), ["and0", "propagate0"]);
	}
	const t = inspect(carryTrace([1, 1, 0, 1], [0, 1, 1, 0], 0));
	assert.deepEqual(t.inputs("sumBit2"), [
		["pair2", "xor2", known(1)], ["store1", "carryWrite1", known(1)],
	]);
	assert.deepEqual(t.dependencies("carryWrite1"), ["carryOut1"]);
	assert.deepEqual(t.dependencies("digit2"), ["sumBit2"]);
	assert.deepEqual([0, 1, 2, 3].map(i => t.cell("store3", "sum", i)), [1, 0, 0, 0].map(known));
	assert.deepEqual(t.cell("store3", "carry"), known(1));
	const unknown = inspect(carryTrace([null], [0], 0));
	assert.equal(unknown.cell("store0", "sum", 0).status, "unknown");
	assert.deepEqual(unknown.cell("store0", "carry"), known(0));
});

test("VF-02 suspended callers resume with the child's actual return pin", () => {
	for (const [n, result] of [[0, 1], [1, 1], [3, 6], [5, 120]]) {
		const t = inspect(callsTrace(n));
		assert.deepEqual(t.cell("finish", "result"), exact(result));
		assert.equal(t.locationOf("inv" + n, "finish"), null);
		assert.deepEqual(t.dependencies("store"), ["return" + n]);
	}
	const t = inspect(callsTrace(3));
	assert.deepEqual(t.inputs("call2"), [["descend3", "decrement3", exact(2)]]);
	assert.deepEqual(t.locationOf("inv3", "enter1"), { entity: "stack", path: [0] });
	assert.deepEqual(t.locationOf("inv1", "enter1"), { entity: "stack", path: [2] });
	assert.equal(t.locationOf("inv1", "exit1"), null);
	assert.deepEqual(t.inputs("product3"), [["enter3", "push3", exact(3)], ["exit2", "return2", exact(2)]]);
	assert.deepEqual([1, 2, 3].map(i => t.resultCell("return" + i)), [1, 2, 6].map(exact));
	assert.deepEqual(t.dependencies("return3"), ["product3"]);
	assert.deepEqual(t.resultCell("less1"), known(true));
	const source = t.eventById("product3").source!;
	assert.equal(t.artifact.sources![0].text.slice(source.start, source.end), "return n * child");
});

test("VF-03 direct aliases, independent copies, denied writes and retirement retain historical evidence", () => {
	const t = inspect(bindingsTrace());
	assert.deepEqual(t.dependencies("aliasRef"), ["fixedRef"]);
	assert.deepEqual(t.referencesTo("a", "alias").map(r => r.from.entity), ["fixed", "current"]);
	assert.deepEqual(t.cell("duplicate", "original", "count"), t.cell("duplicate", "copy", "count"));
	assert.deepEqual(t.cell("mutate", "original", "count"), known(2));
	assert.deepEqual(t.cell("mutate", "copy", "count"), known(1));
	assert.deepEqual(t.referencesTo("a", "redirect").map(r => r.from.entity), ["fixed"]);
	assert.deepEqual(t.referencesTo("b", "redirect").map(r => r.from.entity), ["current"]);
	assert.deepEqual(t.cell("deny", "fixed"), t.cell("bind", "fixed"));
	assert.equal(t.locationOf("b", "leaveInner"), null);
	assert.deepEqual(t.locationOf("a", "leaveInner"), { entity: "original", path: [] });
	assert.equal(t.locationOf("a", "leaveOuter"), null);
	assert.equal(t.referencesTo("a", "leaveOuter").length, 0);
});

test("VF-04 products and partial sums identify each input and the final destination", () => {
	const t = inspect(productsTrace([[1, 2, 3], [0, -1, 1]], [[4, 1, 2, 3], [5, 2, 1, 4], [6, 3, 1, 2]]));
	assert.deepEqual(t.inputs("multiply002"), [["@initial", undefined, exact(3)], ["@initial", undefined, exact(6)]]);
	assert.deepEqual([0, 1, 2].map(i => t.resultCell("multiply00" + i)), [4, 10, 18].map(exact));
	assert.deepEqual([0, 1, 2].map(i => t.resultCell("add00" + i)), [4, 14, 32].map(exact));
	assert.deepEqual(t.inputs("add002"), [["sum001", "add001", exact(14)], ["pair002", "multiply002", exact(18)]]);
	assert.deepEqual(t.dependencies("write00"), ["add002"]);
	assert.equal(t.cell("sum002", "c", 0, 0).status, "uncomputed");
	assert.deepEqual(t.cell("store00", "c", 0, 0), exact(32));
	assert.equal(t.cell("store00", "c", 0, 1).status, "uncomputed");
	assert.equal(t.chapterOf("sum002")?.id, "cell00");
	assert.deepEqual([0, 1, 2, 3].map(i => t.cell("store13", "c", 1, i)), [1, 1, 0, -2].map(exact));
	assert.throws(() => productsTrace([[1, 2]], [[3]]), RangeError);
});
