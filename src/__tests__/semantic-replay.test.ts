import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "vitest";
import { compileBytes } from "../v3/compiler.js";
import { SemanticError } from "../v3/issue.js";

const bytes = (s: string) => new TextEncoder().encode(s);
const compile = (a: unknown) => compileBytes(bytes(JSON.stringify(a)));
const issue = (code: string, path?: string) => (err: unknown) =>
	err instanceof SemanticError && err.issue.code === code && (path === undefined || err.issue.pointer === path);
const known = (value: unknown, identity?: string) => ({ status: "known", value, identity });
const integer = (n: number) => known({ kind: "integer", coefficient: String(n) });
const list = (...items: unknown[]) => known({ kind: "list", items });
const address = (...path: (number | string)[]) => ({ entity: "x", path });
const cell = (frame: string, ...path: (number | string)[]) =>
	({ frame, target: { kind: "cell" as const, at: address(...path) } });
const write = (value: unknown, ...path: (number | string)[]) => ({ type: "write", at: address(...path), value });
const fact = (id: string, action: unknown) => ({ id, originId: "author", action });
const step = (id: string, ...events: unknown[]) => ({ id, label: id, events });
const identity = (id: string, kind = "object") => ({ id, origin: "author", kind });
function artifact(value: unknown, ...steps: unknown[]) {
	return {
		schemaVersion: 3, id: "sample", origins: [{ id: "author", kind: "authored" }],
		scope: { objective: "Trace inputs", assumptions: [], omissions: [] },
		entities: [{ id: "x", label: "Input", origin: "author" }], relations: [],
		initialState: [{ entity: "x", value }], steps, end: steps.length ? "complete" : "static",
	};
}

test("strict bytes reject duplicate decoded keys at the second token and escape pointers", () => {
	const source = '{"a/b~":1,"a\\u002fb~":2}';
	assert.throws(() => compileBytes(bytes(source)), (err: unknown) => {
		assert.ok(err instanceof SemanticError);
		assert.equal(err.issue.code, "syntax");
		assert.equal(err.issue.pointer, "/a~1b~0");
		assert.equal(source.slice(err.issue.start, err.issue.end), '"a\\u002fb~"');
		return true;
	});
	for (const token of ["-0", "-0.0e-1", "1e-999", "1e999", "9007199254740992", '"\\ud800"'])
		assert.throws(() => compileBytes(bytes('{"x":' + token + '}')), issue("unsafe", "/x"));
	assert.throws(() => compileBytes(bytes('{"__proto__":{}}')), issue("unsafe", "/__proto__"));
	assert.throws(() => compileBytes(Uint8Array.of(0xc0, 0xaf)), issue("syntax"));
	assert.throws(() => compileBytes(bytes("\uFEFF{}")), issue("syntax"));
	assert.throws(() => compileBytes(bytes("[".repeat(32) + "0" + "]".repeat(32))), issue("limit"));
	assert.throws(() => compileBytes(new Uint8Array(4 * 1024 * 1024 + 1)), issue("limit"));
});

test("closed records, shape diagnostics, immutable snapshots and canonical artifact hashes", () => {
	const input = artifact(known(null));
	const trace = compile(input);
	const reordered = compile(Object.fromEntries(Object.entries(input).reverse()));
	assert.equal(trace.sha256, reordered.sha256);
	assert.notEqual(trace.sha256, compile({ ...input, chapters: [] }).sha256);
	assert.ok(Object.isFrozen(trace.artifact.initialState[0].value));
	assert.equal(Reflect.defineProperty(trace.artifact, "id", { value: "other" }), false);
	assert.equal(trace.chapterOf("@initial"), null);
	assert.throws(() => compile({ ...input, schemaVersion: 2 }), issue("version", "/schemaVersion"));
	assert.throws(() => compile({ ...input, extra: false }), issue("shape", "/extra"));
	assert.throws(() => compile({ ...input, initialState: [] }), issue("reference"));
	assert.throws(() => compile({ ...input, origins: [...input.origins, ...input.origins] }), issue("duplicate"));
	assert.throws(() => compile(artifact(known({ kind: "word", coefficient: "2", signed: false, width: 1,
		overflow: "wrap" }))), issue("numeric"));
	assert.throws(() => compile(artifact(known({ kind: "sparse", length: 1, entries: [
		{ index: 1, cell: known(4) },
	] }))), issue("shape"));
});

test("verify old input and output pins after overwrite, preserve direct links and chapter order", () => {
	const read = fact("read", { type: "read", from: cell("@initial"), value: integer(2) });
	const check = fact("sum", {
		type: "check", op: "add", inputs: [
			{ pin: "a", from: { frame: "take", target: { kind: "event", id: "read" } } },
			{ pin: "b", literal: integer(3) },
		], output: { pin: "out", value: integer(5) }, outcome: "ok",
	});
	const pin = (name: string) => ({ frame: "add", target: { kind: "pin" as const, event: "sum", pin: name } });
	const store = fact("store", { ...write(integer(5)), via: pin("out") });
	const input = {
		...artifact(integer(2), step("take", read), step("add", check),
			step("save", store), step("again", fact("replace", write(integer(9))))),
		chapters: [{ id: "intro", label: "Intro", first: "take", last: "again" }],
	};
	const trace = compile(input);
	assert.equal(trace.chapterOf("save")?.id, "intro");
	assert.equal(JSON.stringify(trace.valueOf(pin("a"))), JSON.stringify(integer(2)));
	assert.equal(JSON.stringify(trace.valueOf(pin("out"))), JSON.stringify(integer(5)));
	assert.equal(JSON.stringify(trace.valueOf(cell("again"))), JSON.stringify(integer(9)));
	assert.deepEqual(trace.dependenciesOf("store").map(e => e.id), ["sum"]);
	assert.deepEqual(trace.links("read", "down", 0).items, [{ kind: "data", event: "sum" }]);
	assert.equal(trace.links("read", "down", 1).total, 1);
	assert.throws(() => trace.links("read", "down", 2), issue("reference"));
	assert.throws(() => trace.valueOf({ ...pin("a"), frame: "again" }), issue("occurrence"));
	assert.throws(() => compile({ ...input, chapters: [{ ...input.chapters[0], last: "save" }] }), issue("group"));
	assert.throws(() => compile(artifact(integer(2), step("take", read, check))), issue("occurrence"));
});

test("atomic sibling edits exchange equal owners without transient duplicates", () => {
	const a = known(7, "left"), b = known(7, "right");
	const swap = step("swap", fact("one", write(b, 0)), fact("two", write(a, 1)));
	const input = { ...artifact(list(a, b), swap), identities: [identity("left"), identity("right")] };
	const trace = compile(input);
	assert.deepEqual(trace.locationOf("left", "@initial"), address(0));
	assert.deepEqual(trace.locationOf("left", "swap"), address(1));
	assert.throws(() => compile({ ...input, steps: [step("bad", fact("only", write(b, 0)))] }), issue("identity"));
	assert.throws(() => compile({ ...input, steps: [step("bad", fact("parent", write(list(a, b))),
		fact("child", write(b, 1)))] }), issue("conflict"));
	assert.throws(() => compile({ ...input, steps: [step("bad", fact("missing", write(a, 2)))] }), issue("reference"));
	assert.deepEqual(trace.locationOf("right", "swap"), address(0));
});

test("dormant storage can change before activation, but retired owners cannot return", () => {
	const presence = (present: boolean) => ({ type: "topology", target: "entity", targetId: "x", present });
	const input = artifact(known(1), step("save", fact("set", write(known(2, "new")))),
		step("show", fact("activate", presence(true))));
	const model = { ...input, identities: [identity("new")], entities: [{ ...input.entities[0], initiallyPresent: false }] };
	const trace = compile(model);
	assert.equal(trace.valueOf(cell("save")).status, "absent");
	assert.deepEqual(trace.locationOf("new", "show"), address());
	assert.throws(() => compile({ ...model, steps: [...input.steps, step("hide", fact("off", presence(false))),
		step("again", fact("on", presence(true)))] }), issue("identity"));
});

test("source digest and half-open UTF-16 spans bind to the embedded revision", () => {
	const text = "a💧b\r\n";
	const digest = createHash("sha256").update(text).digest("hex");
	const input = artifact(known(0));
	const model = (start: number, hash: string) => ({
		...input, sources: [{ id: "doc", revision: "v1", text, digest: hash }],
		entities: [{ ...input.entities[0], source: { doc: "doc", digest: hash, start, end: 3 } }],
	});
	compile(model(1, digest));
	assert.throws(() => compile(model(2, digest)), issue("reference"));
	assert.throws(() => compile(model(1, "0".repeat(64))), issue("hash"));
});

test("binding changes and copy claims preserve live destinations and disjoint owners", () => {
	const ptr = (id: string) => known({ kind: "reference", identity: id, path: [] });
	const a = known(4, "a"), b = known(4, "b");
	const input = { ...artifact(list(a, known(null), ptr("a")),
		step("copy", fact("copied", { ...write(b, 1), effect: "copy", via: cell("@initial", 0) })),
		step("change", fact("changed", { ...write(ptr("b"), 2), effect: "rebind" }))),
		identities: [identity("a"), identity("b")] };
	compile(input);
	assert.throws(() => compile({ ...input, steps: [step("bad", fact("drop", write(known(0), 0)))] }), issue("identity"));
	assert.throws(() => compile({ ...input, steps: [step("bad", fact("noop",
		{ ...write(ptr("a"), 2), effect: "rebind" }))] }), issue("identity"));
});

test("calls require a fresh live owner and return retires it", () => {
	const input = { ...artifact(known(null),
		step("enter", fact("push", write(known(1, "frame"))), fact("call", { type: "call", invocation: "frame", inputs: [] })),
		step("exit", fact("pop", write(known(null))), fact("return", { type: "return", invocation: "frame",
			output: { pin: "result", value: known(2) } }))),
		identities: [identity("frame", "invocation")] };
	const trace = compile(input);
	assert.deepEqual(trace.locationOf("frame", "enter"), address());
	assert.equal(trace.locationOf("frame", "exit"), null);
	assert.throws(() => compile({ ...input, steps: [input.steps[0], step("drop", fact("bad", write(known(null))))] }),
		issue("identity"));
});

test("dormant storage requires declared identities and resolves pointers on activation", () => {
	const input = artifact(known({ kind: "reference", identity: "target", path: [] }));
	const dormant = { ...input, entities: [{ ...input.entities[0], initiallyPresent: false }] };
	assert.throws(() => compile(dormant), issue("reference", "/initialState/0/value/value/identity"));
	const declared = { ...dormant, identities: [identity("target")] };
	assert.equal(compile(declared).valueOf(cell("@initial")).status, "absent");
	const enable = fact("on", { type: "topology", target: "entity", targetId: "x", present: true });
	assert.throws(() => compile({ ...declared, end: "complete", steps: [step("start", enable)] }), issue("identity"));
});

test("charge repeated dense range expansion even when the source snapshot is shared", () => {
	const base = list(...Array.from({ length: 10000 }, () => known(null)));
	const from = { frame: "@initial", target: { kind: "range", at: address(), start: 0, count: 10000 } };
	const repeated = Array.from({ length: 810 }, (_, i) => fact("e" + i, {
		type: "evaluate", operator: "inspect", inputs: [{ pin: "window", from }],
		output: { pin: "ok", value: known(true) }, outcome: "ok",
	}));
	assert.throws(() => compile(artifact(base, step("repeat", ...repeated))), issue("limit"));
});

test("a message preserves phase and links, with no dependency inferred from step order", () => {
	const message = (phase: string) => ({ type: "message", phase, relationId: "edge", messageId: "m" });
	const sent = fact("sent", message("sent"));
	const ack = { ...fact("ack", message("acknowledged")), links: [{ kind: "cause", event: "sent" }] };
	const base = artifact(known(4), step("send", sent), step("other", fact("other", write(known(4)))), step("reply", ack));
	const model = { ...base, relations: [{ id: "edge", origin: "author", from: address(), to: address() }] };
	const trace = compile(model);
	assert.deepEqual(trace.dependenciesOf("other"), []);
	assert.deepEqual(trace.links("ack", "up", 0).items.map(l => l.kind), ["cause"]);
	assert.deepEqual(trace.dependenciesOf("ack").map(e => e.id), ["sent"]);
	assert.throws(() => compile({ ...model, steps: [step("bad", sent, ack)] }), issue("order"));
	const remove = fact("drop", { type: "topology", target: "relation", targetId: "edge", present: false });
	assert.throws(() => compile({ ...model, steps: [step("bad", sent, remove)] }), issue("occurrence"));
});

test("wall intervals retain nanoseconds and compare instants with explicit offsets", () => {
	const start = "2026-12-20T12:00:00.000000002+01:00";
	const make = (end: string) => artifact(known(null), {
		...step("observe", fact("value", { type: "observation", at: address(), value: known(5) })),
		time: { kind: "wall", iso8601: start, clock: "sensor", end },
	});
	compile(make("2026-12-20T11:00:00.000000002Z"));
	assert.throws(() => compile(make("2026-12-20T11:00:00.000000001Z")), issue("order"));
	assert.throws(() => compile(make("2027-02-29T11:00:00Z")), issue("order"));
});

test("storage history keeps authored order, overlaps and unchanged writes without inventing dependencies", () => {
	const range = { kind: "range" as const, at: address(), start: 1, count: 2 };
	const items = list(known(4), known(5), known(6), known(7));
	const trace = compile(artifact(items,
		step("change", fact("outside", write(known(9), 0)), fact("inside", write(known(5), 1))),
		step("capture", fact("read", { type: "read", from: { frame: "change", target: { ...range, start: 2 } },
			value: list(known(6), known(7)) })),
		step("replace", fact("root", write(items)))));
	const history = trace.storageOccurrences(range, 0);
	assert.deepEqual(history.items.map(r => r.target.kind === "event" ? r.target.id : r.frame),
		["@initial", "inside", "read", "root"]);
	assert.deepEqual(trace.storageOccurrences(cell("change", 1).target, 0).items.map(r => r.frame),
		["@initial", "change", "replace"]);
	assert.deepEqual(trace.eventsFor("x").map(e => e.id), ["outside", "inside", "read", "root"]);
	assert.deepEqual(trace.dependenciesOf("read"), []);
	assert.equal(trace.frameCount, 4);
	assert.equal(trace.eventById("inside").action.type, "write");
	assert.throws(() => trace.eventsFor("missing"), issue("reference"));
});

test("storage pages keep their exact total and an empty terminal page", () => {
	const changes = Array.from({ length: 130 }, (_, i) => step("s" + i, fact("e" + i, write(known(i)))));
	const trace = compile(artifact(known(null), ...changes));
	const first = trace.storageOccurrences(cell("@initial").target, 0);
	assert.equal(first.total, 131);
	assert.equal(first.next, 128);
	assert.equal(trace.storageOccurrences(cell("@initial").target, 128).items.length, 3);
	assert.equal(trace.storageOccurrences(cell("@initial").target, 131).items.length, 0);
	assert.throws(() => trace.storageOccurrences(cell("@initial").target, 132), issue("reference"));
});
