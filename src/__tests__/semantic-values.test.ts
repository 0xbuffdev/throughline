import assert from "node:assert/strict";
import { test } from "vitest";
import type { Cell, Checked, Content, Numeric, Occurrence, Path, Write } from "../v3/model.js";
import { SemanticError } from "../v3/issue.js";
import { coefficient, verifyCheck } from "../v3/numeric.js";
import { captureSelection, selectionAt, verifySelectionRead, type Snapshot, type Snapshots } from "../v3/selection.js";

const known = (value: Content): Cell => ({ status: "known", value });
const word = (n: number | bigint, width = 8, signed = true, overflow: "checked" | "wrap" = "checked"): Cell =>
	known({ kind: "word", coefficient: String(n), width, signed, overflow });
const integer = (n: string): Cell => known({ kind: "integer", coefficient: n });
const fixed = (n: number, scale: number): Cell => known({ kind: "fixed", coefficient: String(n), scale });
const unknown: Cell = { status: "unknown", reason: "No sample" };
const skipped: Cell = { status: "uncomputed", reason: "Skipped" };
const absent = { status: "absent" };

function error(code: string, pointer?: string) {
	return (e: unknown) => e instanceof SemanticError && e.issue.code === code &&
		(pointer === undefined || e.issue.pointer === pointer);
}

function frames(initial: Cell, next: Cell = initial): Snapshots {
	const write: Write = { type: "write", at: { entity: "x", path: [] }, value: next };
	return new Map<string, Snapshot>([
		["@initial", { index: 0, cells: new Map([["x", initial]]), writes: new Map() }],
		["reset", { index: 1, cells: new Map([["x", next]]), writes: new Map([["set", write]]) }],
		["retire", { index: 2, cells: new Map([["x", undefined]]), writes: new Map() }],
	]);
}

const cell = (path: Path): Occurrence =>
	({ frame: "@initial", target: { kind: "cell", at: { entity: "x", path } } });
const range = (start: number, count: number, path: Path = []): Occurrence =>
	({ frame: "@initial", target: { kind: "range", at: { entity: "x", path }, start, count } });

test("a checked calculation can use a field captured before a reset", () => {
	const history = frames(word(-6), word(0));
	const original = range(1, 3);
	const reset = { ...original, frame: "reset", producer: "set" };
	const capture = (at: Occurrence, path: string) => captureSelection(history, at, 2, path);
	assert.deepEqual(selectionAt(history, range(1, 1)), known(true));
	assert.deepEqual(selectionAt(history, original), word(5, 3, false));
	verifySelectionRead(history, { type: "read", from: reset, value: word(0, 3, false) }, 2, "/read");

	const check: Checked = {
		type: "check", op: "add", outcome: "ok",
		inputs: [{ pin: "field", from: original }, { pin: "one", literal: word(1, 3, false) }],
		output: { pin: "result", value: word(6, 3, false) },
	};
	verifyCheck(check, capture, "/check");
	assert.throws(() => verifyCheck(check, () => capture(reset, ""), "/check"),
		error("numeric", "/check/output/value"));
	assert.deepEqual(selectionAt(history, reset), word(0, 3, false));
});

test("read boundaries, producers, inactive storage and unknown frames stay distinct", () => {
	const history = frames(word(1));
	const at = range(0, 1);
	const read = { type: "read" as const, from: at, value: known(true) };
	verifySelectionRead(history, read, 1, "");
	assert.throws(() => verifySelectionRead(history, read, 2, ""), error("occurrence", "/from/frame"));
	assert.throws(() => verifySelectionRead(history, { ...read, value: known(1) }, 1, ""), error("occurrence", "/value"));
	const future = { ...at, frame: "reset" };
	assert.throws(() => captureSelection(history, future, 1, ""), error("occurrence", "/frame"));
	const committed = new Map(history);
	committed.delete("reset");
	assert.throws(() => verifySelectionRead(committed, { ...read, from: future }, 1, ""),
		error("occurrence", "/from/frame"));
	assert.throws(() => selectionAt(history, { ...at, producer: "set" }), error("occurrence", "/producer"));
	assert.throws(() => selectionAt(history, { ...at, frame: "other" }), error("reference", "/frame"));
	assert.throws(() => selectionAt(history, { ...at, frame: "reset", producer: "other" }), error("occurrence"));
	assert.deepEqual(selectionAt(history, { ...at, frame: "retire" }), absent);
	assert.throws(() => captureSelection(history, { ...at, frame: "retire" }, 3, ""), error("occurrence"));
});

test("a write of one child cannot produce a wider range", () => {
	const first = known({ kind: "list", items: [known(1), known(2)] });
	const next = known({ kind: "list", items: [known(1), known(3)] });
	const set: Write = { type: "write", at: { entity: "x", path: [1] }, value: known(3) };
	const history = new Map(frames(first, next));
	history.set("reset", { ...history.get("reset")!, writes: new Map([["set", set]]) });
	const selected = { ...range(1, 1), frame: "reset", producer: "set" };
	assert.deepEqual(selectionAt(history, selected), known({ kind: "list", items: [known(3)] }));
	assert.throws(() => selectionAt(history, { ...selected, target: range(0, 2).target }), error("occurrence"));
	assert.throws(() => selectionAt(history, { ...selected, target: range(0, 1).target }), error("occurrence"));
});

test("nested selections preserve child identity and status without copying the owner", () => {
	const owned = Object.freeze({ status: "known" as const, identity: "item", value: false });
	const list: Cell = { status: "known", identity: "owner", value: { kind: "list", items: [owned, unknown] } };
	const history = frames(known({ kind: "record", fields: [
		{ key: "0", cell: list }, { key: "link", cell: known({ kind: "reference", identity: "item", path: [] }) },
	] }));
	assert.deepEqual(selectionAt(history, cell([0])), absent);
	assert.deepEqual(selectionAt(history, cell(["0", "0"])), absent);
	assert.equal(selectionAt(history, cell(["0", 0])), owned);
	assert.equal(selectionAt(history, cell(["0", 1, "next"])), unknown);
	assert.deepEqual(selectionAt(history, cell(["link", 0])), absent);
	const slice = selectionAt(history, range(0, 2, ["0"]));
	assert.deepEqual(slice, known({ kind: "list", items: [owned, unknown] }));
	assert.ok(Object.isFrozen(slice));
	assert.equal(selectionAt(frames(skipped), range(0, 1)), skipped);
	assert.equal(selectionAt(frames(unknown), range(0, 1)), unknown);
});

test("sparse slices preserve holes, rebase entries and never expand the logical length", () => {
	const history = frames(known({ kind: "sparse", length: 1_000_000, entries: [
		{ index: 0, cell: known(7) }, { index: 2, cell: known(null) }, { index: 3, cell: skipped },
	] }), known({ kind: "sparse", length: 1, entries: [] }));
	assert.deepEqual(selectionAt(history, cell([1])), absent);
	assert.deepEqual(selectionAt(history, cell([2])), known(null));
	assert.equal(selectionAt(history, cell([3])), skipped);
	assert.deepEqual(selectionAt(history, range(1, 3)), known({ kind: "sparse", length: 3, entries: [
		{ index: 1, cell: known(null) }, { index: 2, cell: skipped },
	] }));
	assert.deepEqual(selectionAt(history, range(4, 999_996)), known({ kind: "sparse", length: 999_996, entries: [] }));
	assert.deepEqual(selectionAt(history, { ...range(1, 3), frame: "reset" }), absent);
	assert.throws(() => captureSelection(history, range(4, 999_997), 1, ""), error("occurrence"));
});

test("bounds are checked before extraction and sign bits preserve the unsigned pattern", () => {
	for (const width of [2, 8, 16, 53, 64, 128, 256]) {
		const half = 2n ** BigInt(width - 1);
		for (const n of [-half, -1n, 0n, half - 1n]) {
			const history = frames(word(n, width));
			assert.deepEqual(selectionAt(history, range(0, width)), word(n < 0n ? n + 2n * half : n, width, false));
			assert.deepEqual(selectionAt(history, range(width - 1, 1)), known(n < 0n));
			assert.deepEqual(selectionAt(history, range(0, 1)), known(n % 2n !== 0n));
			assert.deepEqual(selectionAt(history, range(width - 1, 2)), absent);
			assert.deepEqual(selectionAt(history, range(Number.MAX_SAFE_INTEGER, 1)), absent);
		}
	}
	const history = frames(word(0));
	assert.throws(() => selectionAt(history, range(0, 0)), error("reference", "/target/count"));
	assert.throws(() => selectionAt(history, range(-1, 1)), error("reference", "/target/start"));
	assert.throws(() => selectionAt(history, cell(["__proto__"])), error("unsafe"));
	assert.throws(() => selectionAt(history, cell(Array(33).fill(0))), error("limit"));
});

function check(op: Checked["op"], a: Cell, b: Cell, result: Cell, outcome: Checked["outcome"] = "ok") {
	verifyCheck({
		type: "check", op, outcome, inputs: [{ pin: "a", literal: a }, { pin: "b", literal: b }],
		output: { pin: "out", value: result },
	}, () => { throw Error("unexpected capture"); }, "");
}

test("exact checks distinguish signed wrap, unsigned wrap, overflow and large coefficients", () => {
	const signed = (n: number) => word(n, 8, true, "wrap");
	const unsigned = (n: number) => word(n, 8, false, "wrap");
	check("add", signed(127), signed(1), signed(-128));
	check("subtract", unsigned(0), unsigned(1), unsigned(255));
	check("add", unsigned(250), unsigned(10), unsigned(4));
	check("add", word(127), word(1), skipped, "overflow");
	check("add", integer("9".repeat(78)), integer("1"), skipped, "overflow");
	check("multiply", integer("9007199254740993"), integer("3"), integer("27021597764222979"));
	check("multiply", fixed(-125, 2), fixed(20, 2), fixed(-2500, 4));
	check("less", signed(-128), signed(127), known(true));
	check("equal", fixed(4, 2), fixed(5, 2), known(false));
	check("add", unknown, word(1), unknown, "unknown");
});

test("false claims, mixed metadata and unsupported numbers fail closed", () => {
	for (const invalid of ["-0", "+1", "01", "1.0", "1e2", "9".repeat(79)])
		assert.throws(() => coefficient({ kind: "integer", coefficient: invalid }, ""), error("numeric"));
	const invalid: Numeric[] = [
		{ kind: "word", coefficient: "128", signed: true, width: 8, overflow: "wrap" },
		{ kind: "word", coefficient: "-1", signed: false, width: 8, overflow: "checked" },
		{ kind: "word", coefficient: "0", signed: false, width: 257, overflow: "checked" },
		{ kind: "fixed", coefficient: "1", scale: 19 },
	];
	for (const value of invalid) assert.throws(() => coefficient(value, ""), error("numeric"));
	const litres = known({ kind: "integer", coefficient: "3", unit: "L" });
	const kg = known({ kind: "integer", coefficient: "3", unit: "kg" });
	for (const [a, b] of [[litres, kg], [word(2), word(2, 7)], [fixed(1, 1), fixed(1, 2)],
		[known(true), known(1)], [known(1), known(1)], [skipped, word(1)]])
		assert.throws(() => check("equal", a, b, known(true)), error("numeric"));
	assert.throws(() => check("multiply", litres, litres, integer("9")), error("numeric"));
	assert.throws(() => check("multiply", fixed(1, 10), fixed(2, 10), fixed(2, 18)), error("numeric"));
	assert.throws(() => check("add", unknown, word(1), word(1)), error("numeric"));
	assert.throws(() => check("add", word(127), word(1), word(-128)), error("numeric"));
	assert.throws(() => check("add", integer("1"), integer("2"),
		{ status: "known", identity: "new", value: { kind: "integer", coefficient: "3" } }), error("numeric"));
});

test("checks require two operands and three distinct pins", () => {
	const input = { pin: "input", literal: word(0) };
	const output = { pin: "output", value: word(0) };
	const base: Checked = { type: "check", op: "add", outcome: "ok", inputs: [input], output };
	const verify = (claim: Checked) => verifyCheck(claim, () => unknown, "/claim");
	assert.throws(() => verify(base), error("shape", "/claim/inputs"));
	assert.throws(() => verify({ ...base, inputs: [input, input] }), error("duplicate", "/claim/inputs/1/pin"));
	assert.throws(() => verify({ ...base, inputs: [input, { ...input, pin: "output" }] }),
		error("duplicate", "/claim/output/pin"));
});
