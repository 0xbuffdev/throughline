import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "vitest";
import { compilationBudget, MAX_BYTES } from "../v3/budget";
import { compileBytes, compileTrusted } from "../v3/compiler";
import { SemanticError } from "../v3/issue";

const bytes = (s: string) => new TextEncoder().encode(s);
const compile = (value: unknown) => compileBytes(bytes(JSON.stringify(value)));
const known = (value: unknown) => ({ status: "known", value });
const at = { entity: "x", path: [] };
const fact = (id: string, action: unknown) => ({ id, action, originId: "author" });
const step = (id: string, ...events: unknown[]) => ({ id, label: id, events });
const write = (id: string) => fact(id, { type: "write", at, value: known(1) });
function artifact(...steps: unknown[]) {
	return {
		schemaVersion: 3, id: "sample", origins: [{ id: "author", kind: "authored" }],
		scope: { objective: "💡 boundaries", assumptions: [], omissions: [] },
		entities: [{ id: "x", label: "X", origin: "author" }], relations: [],
		initialState: [{ entity: "x", value: known(0) }], steps, end: steps.length ? "complete" : "static",
	};
}
function fails(code: string, pointer?: string) {
	return (e: unknown) => e instanceof SemanticError && e.issue.code === code &&
		(pointer === undefined || pointer === e.issue.pointer);
}

test("version, structure, uniqueness, static references, replay and digest have distinct precedence", () => {
	const duplicate = step("s", write("same"), write("same"));
	const a = { ...artifact(duplicate), entities: [{ id: "x", origin: "missing", label: "X" }] };
	assert.throws(() => compile({ ...a, schemaVersion: 2, extra: 1 }), fails("version", "/schemaVersion"));
	assert.throws(() => compile({ ...a, title: true }), fails("shape", "/title"));
	assert.throws(() => compile({ ...a, entities: [{ id: "x", origin: false }] }), fails("shape", "/entities/0/label"));
	assert.throws(() => compile(a), fails("duplicate", "/steps/0/events/1/id"));
	const conflict = step("first", write("one"), write("two"));
	const missing = step("later", fact("read", { type: "read", from: { frame: "first",
		target: { kind: "cell", at: { entity: "missing", path: [] } } }, value: known(1) }));
	const sources = [{ id: "doc", revision: "r", text: "x", digest: "0".repeat(64) }];
	assert.throws(() => compile({ ...artifact(conflict, missing), sources }),
		fails("reference", "/steps/1/events/0/action/from/target/at/entity"));
	assert.throws(() => compile({ ...artifact(conflict), sources }), fails("conflict", "/steps/0/events/1/action/at"));
	assert.throws(() => compile({ ...artifact(), sources }), fails("hash", "/sources/0/digest"));
});

test("canonical key order and numeric array order choose the second duplicate and its UTF-16 span", () => {
	const pins = Array.from({ length: 12 }, (_, i) => ({ pin: "p" + i, literal: known(false) }));
	pins[10].pin = "p0";
	pins[2].pin = "p1";
	const calc = fact("f", { type: "evaluate", operator: "select", inputs: pins,
		output: { pin: "p0", value: known(true) }, outcome: "ok" });
	const a = artifact(step("s", calc));
	const bad = { ...a, terms: [{ id: "t", origin: "author", form: "atom", label: "X", children: [] }] };
	for (const record of [bad, Object.fromEntries(Object.entries(bad).reverse())]) {
		const source = JSON.stringify(record, null, 2);
		assert.throws(() => compileBytes(bytes(source)), (err: unknown) => {
			assert.ok(err instanceof SemanticError);
			const { pointer, code, start, end } = err.issue;
			assert.equal(code, "duplicate");
			assert.equal(pointer, "/steps/0/events/0/action/inputs/2/pin");
			assert.equal(source.slice(start, end), '"p1"');
			assert.equal(start, source.indexOf('"p1"', source.indexOf('"p1"') + 1));
			return true;
		});
	}
	const origin = a.origins[0];
	assert.throws(() => compile({ ...bad, origins: [origin, origin], entities: [...a.entities, ...a.entities] }),
		fails("duplicate", "/entities/1/id"));
	assert.throws(() => compile({ ...bad, initialState: [...a.initialState, ...a.initialState] }),
		fails("duplicate", "/initialState/1/entity"));
});

test("duplicate fields, claim evidence and links are checked before references", () => {
	const a = artifact(step("first", write("one")));
	const field = { key: "name", cell: known(1) };
	const seed = { entity: "x", value: known({ kind: "record", fields: [field, field] }) };
	const claim = { id: "c", kind: "assertion", originId: "missing", text: "X",
		evidenceEventIds: ["missing", "missing"], review: "unreviewed" };
	assert.throws(() => compile({ ...a, claims: [claim], initialState: [seed] }),
		fails("duplicate", "/claims/0/evidenceEventIds/1"));
	assert.throws(() => compile({ ...a, initialState: [seed], title: 2 }), fails("shape", "/title"));
	assert.throws(() => compile({ ...a, initialState: [seed] }), fails("duplicate", "/initialState/0/value/value/fields/1/key"));
	const link = { event: "missing", kind: "data" };
	assert.throws(() => compile(artifact(step("s", { ...write("x"), links: [link, link] }))),
		fails("duplicate", "/steps/0/events/0/links/1"));
});

test("trusted data is detached and round trips through canonical schema 3 bytes", () => {
	const shared = known(7);
	const input = { ...artifact(step("s", write("update"))),
		initialState: [{ entity: "x", value: known({ kind: "list", items: [shared, shared] }) }] };
	const trace = compileTrusted(input);
	const canonical = trace.serialize();
	shared.value = 99;
	assert.equal(trace.serialize(), canonical);
	assert.deepEqual(trace.valueAt(0, "x", [0]), trace.valueAt(0, "x", [1]));
	assert.equal(JSON.stringify(trace.valueAt(0, "x", [0])), JSON.stringify(known(7)));
	const again = compileBytes(bytes(canonical));
	assert.equal(again.sha256, trace.sha256);
	assert.deepEqual(again.diff(0, 1), trace.diff(0, 1));
	assert.deepEqual(again.stateAt(0), trace.stateAt(0));
	assert.equal(Object.hasOwn(again.artifact, "sources"), false);
	assert.throws(() => compileTrusted({ ...input, schemaVersion: 2 }), fails("version", "/schemaVersion"));
});

test("trusted builders reject accessors, exotic values, cycles and non-JSON array properties without invoking hooks", () => {
	let called = 0;
	const getter = Object.defineProperty({}, "name", { get() { called++; return 2; }, enumerable: true });
	const hidden = Object.defineProperty({}, "name", { value: 2 });
	const cycle: Record<string, unknown> = {};
	cycle.self = cycle;
	for (const bad of [getter, hidden, cycle, new Date(), new Array(2), Object.assign([1], { extra: 1 }),
		{ [Symbol("hidden")]: true }, { toJSON() { called++; } }, undefined, -0, Infinity, NaN, 2n, "\ud800"]) {
		assert.throws(() => compileTrusted({ ...artifact(), title: bad }), fails("unsafe"));
	}
	assert.equal(called, 0);
});

test("byte inputs reject proxies and ignore shadow length properties", () => {
	let calls = 0;
	const wrapped = new Proxy(new Uint8Array(), {
		getPrototypeOf() { calls++; return Uint8Array.prototype; },
		get() { calls++; return 1; },
	});
	assert.throws(() => compileBytes(wrapped), fails("unsafe"));
	const input = new Uint8Array(MAX_BYTES + 1);
	Object.defineProperty(input, "byteLength", { get() { calls++; return 1; } });
	assert.throws(() => compileBytes(input), fails("limit"));
	assert.equal(calls, 0);
});

test("both original and canonical UTF-8 representations have a four MiB ceiling", () => {
	const a = { ...artifact(), title: "🌍" };
	const padding = MAX_BYTES - bytes(JSON.stringify(a)).length;
	const text = JSON.stringify({ ...a, title: a.title + "a".repeat(padding) });
	assert.equal(bytes(text).length, MAX_BYTES);
	assert.equal(bytes(compileBytes(bytes(text)).serialize()).length, MAX_BYTES);
	assert.throws(() => compileBytes(bytes(text + " ")), fails("limit"));
	// Expanding 1e-6 to 0.000001 adds four bytes in the canonical encoding.
	const expanded = text.replace('"value":0', '"value":1e-6').replace("aaaaa", "");
	assert.ok(bytes(expanded).length < MAX_BYTES);
	assert.throws(() => compileBytes(bytes(expanded)), fails("limit"));
	assert.throws(() => compileTrusted({ ...a, title: a.title + "a".repeat(padding + 1) }), fails("limit"));
});

test("compiled units charge every shared expansion, including values in unchanged frames", () => {
	const meter = compilationBudget();
	const shared = Object.freeze({ status: "known", value: 1 });
	meter.charge(8_000_000 - 10, "");
	meter.expand(shared, "/first");
	meter.expand(shared, "/second");
	assert.throws(() => meter.expand(shared, "/third"), fails("limit", "/third"));
	for (const n of [-1, Infinity, NaN, 0.5, Number.MAX_SAFE_INTEGER])
		assert.throws(() => compilationBudget().charge(n, ""), fails("limit"));
	const initialState = [{ entity: "x", value: known({ kind: "list",
		items: Array.from({ length: 10000 }, () => known(null)) }) }];
	const steps = Array.from({ length: 140 }, (_, i) =>
		step("s" + i, fact("e" + i, { type: "observation", at, value: known(i) })));
	assert.throws(() => compile({ ...artifact(...steps), initialState }), fails("limit"));
});

test("64 pins include the output and 32 path segments are legal", () => {
	const evaluate = (n: number) => fact("calc", { type: "evaluate", operator: "f",
		inputs: Array.from({ length: n }, (_, i) => ({ pin: "i" + i, literal: known(i) })),
		output: { pin: "answer", value: known(42) }, outcome: "ok" });
	const trace = compile(artifact(step("s", evaluate(63))));
	assert.equal(trace.operands("calc").length, 63);
	assert.throws(() => compile(artifact(step("s", evaluate(64)))), fails("limit", "/steps/0/events/0/action/inputs"));
	assert.equal(trace.valueAt(0, "x", Array(32).fill("x")).status, "absent");
	assert.throws(() => trace.valueAt(0, "x", Array(33).fill("x")), fails("limit"));
});

function rows<T>(n: number, make: (i: number) => T) {
	return Array.from({ length: n }, (_, i) => make(i));
}
const sample = (i: number) => fact("f" + i, { type: "observation", at, value: known(i) });
const steps = (n: number) => rows(n, i => step("s" + i, sample(i)));
const doc = (i: number, text = "x") => ({ id: "d" + i, text, revision: "r",
	digest: createHash("sha256").update(text).digest("hex") });

function boundary(label: string, maximum: number, model: (n: number) => object, pointer: string) {
	test("accept the maximum and reject one extra for " + label, () => {
		compile({ ...artifact(), ...model(maximum) });
		assert.throws(() => compile({ ...artifact(), ...model(maximum + 1) }), fails("limit", pointer));
	});
}
boundary("entities", 200, n => ({
	entities: rows(n, i => ({ id: "e" + i, label: "X", origin: "author" })),
	initialState: rows(n, i => ({ entity: "e" + i, value: known(i) })),
}), "/entities");
boundary("relations", 1000, n => ({
	relations: rows(n, i => ({ id: "r" + i, origin: "author", from: at, to: at })),
}), "/relations");
boundary("groups", 200, n => ({ groups: rows(n, i => ({ id: "g" + i, label: "G" })) }), "/groups");
boundary("group depth", 32, n => ({
	groups: rows(n, i => ({ id: "g" + i, label: "G", parentId: i ? "g" + (i - 1) : undefined })),
}), "/groups/32/parentId");
boundary("steps", 2000, n => ({ steps: steps(n), end: "complete" }), "/steps");
boundary("chapters", 2000, n => ({
	steps: steps(2000), end: "complete",
	chapters: rows(n, i => ({ id: "c" + i, label: "C", first: "s" + i, last: "s" + i })),
}), "/chapters");
boundary("events", 10000, n => ({ steps: [step("s", ...rows(n, sample))], end: "complete" }), "/steps/0/events");
boundary("claims", 1000, n => ({
	claims: rows(n, i => ({ id: "c" + i, originId: "author", text: "X", review: "unreviewed",
		evidenceEventIds: [], kind: "assertion" })),
}), "/claims");
boundary("sources", 200, n => ({ sources: rows(n, i => doc(i)) }), "/sources");
boundary("source UTF-16 units", 262144, n => ({
	sources: [doc(0, "💡"), doc(1, "x".repeat(n - 2))],
}), "/sources/1/text");
boundary("terms", 10000, n => ({
	terms: rows(n, i => ({ id: "t" + i, origin: "author", label: "A", children: [], form: "atom" })),
}), "/terms");
boundary("term depth", 32, n => ({
	terms: rows(n, i => ({ id: "t" + i, origin: "author", label: "A",
		children: i ? ["t" + (i - 1)] : [], form: i ? "group" : "atom" })),
}), "/terms/32/children/0");
boundary("identities", 10000, n => ({
	identities: rows(n, i => ({ id: "i" + i, origin: "author", kind: "object" })),
}), "/identities");
boundary("ports per entity", 64, n => ({
	entities: [{ ...artifact().entities[0],
		ports: rows(n, i => ({ id: "p" + i, side: "in", label: "P", path: [] })) }],
}), "/entities/0/ports");
boundary("sparse length", 1000000, n => ({
	initialState: [{ entity: "x", value: known({ kind: "sparse", length: n, entries: [] }) }],
}), "/initialState/0/value/value/length");

test("spans share one budget across declarations and event evidence", () => {
	const source = doc(0);
	const span = { doc: source.id, digest: source.digest, start: 0, end: 1 };
	const model = (n: number) => ({
		...artifact(step("s", ...rows(n, i => ({ ...sample(i), source: span })))),
		sources: [source], entities: [{ ...artifact().entities[0], source: span }],
	});
	const trace = compile(model(9999));
	assert.equal(trace.occurrences({ kind: "source", span }, 0).total, 10001);
	assert.throws(() => compile(model(10000)), fails("limit", "/steps/0/events/9999/source"));
});

test("explicit links and implicit consumption share the 40,000-edge budget", () => {
	const model = (source: string) => artifact(step("sources", ...rows(201, sample)),
		step("targets", ...rows(200, i => ({
			...fact("t" + i, { type: "evaluate", operator: "inspect", outcome: "ok",
				inputs: [{ pin: "i", from: { frame: "sources", target: { kind: "event", id: source } } }],
				output: { pin: "o", value: known(1) } }),
			links: rows(200, j => ({ kind: "data", event: "f" + j })),
		}))));
	const trace = compile(model("f0"));
	assert.equal(trace.links("f0", "down", 0).total, 200);
	assert.equal(trace.links("t0", "up", 128).items.length, 72);
	assert.throws(() => compile(model("f200")), fails("limit"));
});

test("malformed query records never leak native exceptions or select another index", () => {
	const trace = compile(artifact(step("run", fact("evaluate", {
		type: "evaluate", operator: "constant", inputs: [], outcome: "ok", output: { pin: "out", value: known(1) },
	}))));
	const forged = [
		null, {}, { kind: "cell" }, { kind: "cell", at: null }, { kind: "range", at, count: 1 },
		{ kind: "entity", id: "x", extra: true }, { kind: "pin/evaluate", id: "out" },
		{ kind: "pin", pin: "out", event: "evaluate/other" }, { kind: "entity", id: ["x"] },
		{ kind: "cell", at: { ...at, path: [-0] } }, { kind: "cell", at: { ...at, path: [Infinity] } },
	];
	for (const input of forged) {
		const target = input as unknown as Parameters<typeof trace.occurrences>[0];
		assert.throws(() => trace.occurrences(target, 0), fails("reference"));
		assert.throws(() => trace.valueOf({ frame: "run", target }), fails("reference"));
	}
	assert.throws(() => trace.valueOf(null as never), fails("reference"));
	assert.throws(() => trace.valueOf({ frame: "run", target: { kind: "cell", at }, extra: true } as never),
		fails("reference", "/extra"));
	for (const offset of [-0, -1, 0.25, Infinity, NaN, Number.MAX_SAFE_INTEGER]) {
		assert.throws(() => trace.occurrences({ kind: "cell", at }, offset), fails("reference", "/offset"));
		assert.throws(() => trace.links("evaluate", "up", offset), fails("reference", "/offset"));
	}
});

test("inspector paths and targets reject accessors without invoking them", () => {
	const trace = compile(artifact(step("s", write("first"))));
	let calls = 0;
	const getter = { enumerable: true, get() { calls++; return "x"; } };
	const target = { kind: "cell" as const, at: Object.defineProperty({ ...at }, "entity", getter) };
	const occurrence = Object.defineProperty({ frame: "s", target }, "frame", getter);
	assert.throws(() => trace.valueOf(occurrence), fails("unsafe", "/frame"));
	assert.throws(() => trace.occurrences(target, 0), fails("unsafe", "/target/at/entity"));
	for (const path of [
		Object.defineProperty([] as string[], 0, getter), new Array<string>(1),
		Object.assign([0], { extra: "unexpected" }),
		Object.defineProperty([0], Symbol.iterator, getter),
	]) {
		assert.throws(() => trace.history("x", path), fails("unsafe"));
		assert.throws(() => trace.valueAt(1, "x", path), fails("unsafe"));
		assert.throws(() => trace.occurrences({ kind: "cell", at: { entity: "x", path } }, 0), fails("unsafe"));
	}
	assert.equal(calls, 0);
});

test("query evidence and diagnostics retain their original immutable addresses", () => {
	const trace = compile(artifact(step("s", write("first"))));
	const path: string[] = [];
	const target = { kind: "cell" as const, at: { entity: "x", path } };
	const first = trace.occurrences(target, 0).items[0];
	let diagnostic: SemanticError | undefined;
	try { trace.valueOf({ frame: "s", target, producer: "wrong" }); }
	catch (err) {
		assert.ok(err instanceof SemanticError);
		diagnostic = err;
	}
	assert.equal(diagnostic?.issue.code, "occurrence");
	path.push("changed");
	target.at.entity = "changed";
	for (const result of [first.target, diagnostic?.issue.target]) {
		assert.ok(result && result.kind === "cell");
		assert.deepEqual(result.at, at);
		assert.ok(Object.isFrozen(result.at) && Object.isFrozen(result.at.path));
	}
});

for (const kind of ["record", "sparse"]) {
	test("dormant " + kind + " updates charge slots and both entry properties", () => {
		const data = kind === "record"
			? { kind, fields: rows(3000, i => ({ key: "k" + i, cell: known(i) })) }
			: { kind, length: 3000, entries: rows(3000, index => ({ index, cell: known(index) })) };
		const model = (n: number) => ({
			...artifact(...rows(n, i => step("s" + i, fact("w" + i, {
				type: "write", at: { entity: "x", path: [kind === "record" ? "k0" : 0] }, value: known(i),
			})))),
			entities: [{ ...artifact().entities[0], initiallyPresent: false }],
			initialState: [{ entity: "x", value: known(data) }],
		});
		// Each additional edit includes a full rebuild and the history
		// indexes. Sparse lookup also visits the binary-search path.
		const last = kind === "record" ? 884 : 883;
		assert.equal(compile(model(last)).frameCount, last + 1);
		assert.throws(() => compile(model(last + 1)), (error: unknown) => {
			assert.ok(error instanceof SemanticError);
			assert.equal(error.issue.code, "limit");
			assert.match(error.issue.pointer, /^\/steps\/\d+\/events\/0/);
			return true;
		});
	});
}
