import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "vitest";
import { compileBytes } from "../v3/compiler";
import { SemanticError } from "../v3/issue";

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
	const history = trace.occurrences(range, 0);
	assert.deepEqual(history.items.map(r => r.target.kind === "event" ? r.target.id : r.frame),
		["@initial", "inside", "read", "root"]);
	assert.deepEqual(trace.occurrences(cell("change", 1).target, 0).items.map(r => r.frame),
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
	const first = trace.occurrences(cell("@initial").target, 0);
	assert.equal(first.total, 131);
	assert.equal(first.next, 128);
	assert.equal(trace.occurrences(cell("@initial").target, 128).items.length, 3);
	assert.equal(trace.occurrences(cell("@initial").target, 131).items.length, 0);
	assert.throws(() => trace.occurrences(cell("@initial").target, 132), issue("reference"));
});

test("require exactly schema 3 without fallback, ambiguous payloads or automatic upgrades", () => {
	const a = artifact(known(1), step("s", fact("f", write(known(2)))));
	for (const schemaVersion of [undefined, 1, 2, "3", 4])
		assert.throws(() => compile({ ...a, schemaVersion }), issue("version", "/schemaVersion"));
	assert.throws(() => compile({ ...a, initialState: { x: known(1) } }), issue("shape", "/initialState"));
	assert.throws(() => compile({ ...a, steps: [step("s", {
		...fact("f", write(known(2))), dependsOn: [],
	})] }), issue("shape", "/steps/0/events/0/dependsOn"));
	assert.throws(() => compile(artifact(known([1, 2]))), issue("shape"));
});

test("diff and history keep authored paths and compare whole commits at the selected path", () => {
	const trace = compile(artifact(list(known(1), known(2)),
		step("edit", fact("b", write(known(3), 1)), fact("a", write(known(1), 0))),
		step("replace", fact("all", write(list(known(4))))),
		step("hide", fact("drop", { type: "topology", target: "entity", targetId: "x", present: false }))));
	assert.deepEqual(trace.diff(0, 1).map(e => e.eventId), ["b", "a"]);
	assert.deepEqual(trace.diff(2, 2), []);
	assert.deepEqual(trace.diff(1, 3).map(e => e.kind), ["write", "presence"]);
	assert.deepEqual(trace.history("x", [1]).map(e => [e.eventId, e.path, e.before.status, e.after.status]),
		[["b", [1], "known", "known"], ["all", [], "known", "absent"]]);
	assert.deepEqual(trace.history("x").map(e => e.eventId), ["b", "a", "all"]);
	assert.deepEqual(trace.history("x", [0])[0].before, trace.history("x", [0])[0].after);
	const root = trace.history("x", []);
	assert.deepEqual(root[0].after, root[1].after);
	assert.equal(root[0].before, trace.stateAt(0).values.x);
	assert.equal(root[1].after, trace.valueAt(1, "x"));
	assert.deepEqual(trace.stateAt(3).presentEntityIds, []);
	assert.equal(trace.valueAt(3, "x").status, "absent");
	assert.equal(trace.stateAt(3).values.x.status, "absent");
	assert.ok(Object.isFrozen(trace.stateAt(2).values));
	assert.ok(Object.isFrozen(root[1]) && Object.isFrozen(trace.diff(0, 2)));
	assert.throws(() => trace.diff(2, 1), issue("order"));
	for (const i of [-1, 0.5, 4, NaN]) assert.throws(() => trace.stateAt(i), issue("reference"));
	assert.throws(() => trace.history("missing"), issue("reference"));
	assert.throws(() => trace.history("x", ["constructor"]), issue("unsafe"));
});

test("index live reference sites at the captured boundary including swaps and unbinding", () => {
	const owner = known(3, "item");
	const ptr = known({ kind: "reference", identity: "item", path: [] });
	const trace = compile({ ...artifact(list(owner, known(null), ptr, ptr),
		step("swap", fact("out", write(known(null), 0)), fact("in", write(owner, 1))),
		step("release", fact("clear", { ...write(known(null), 2), effect: "unbind" })),
		step("read", fact("past", { type: "evaluate", operator: "snapshot",
			inputs: [{ pin: "old", from: cell("@initial", 0) }], output: { pin: "v", value: known(3) }, outcome: "ok" }))),
		identities: [identity("item")] });
	assert.deepEqual(trace.referencesTo("item", "@initial").map(r => [r.from, r.to]),
		[[address(2), address(0)], [address(3), address(0)]]);
	const refs = trace.referencesTo("item", "release");
	assert.deepEqual(refs.map(r => [r.from, r.to]), [[address(3), address(1)]]);
	assert.ok(Object.isFrozen(refs) && Object.isFrozen(refs[0].to.path));
	const rows = trace.occurrences({ kind: "identity", id: "item" }, 0).items;
	assert.deepEqual(rows.flatMap(r => r.target.kind === "event" ? [r.target.id] : []), ["out", "in", "clear", "past"]);
	assert.deepEqual(rows.flatMap(r => r.frame === "swap" && r.target.kind === "cell" ? [r.target.at] : []),
		[address(1), address(2), address(3)]);
	assert.throws(() => trace.referencesTo("missing", "swap"), issue("reference"));
	assert.throws(() => trace.referencesTo("item", "bad"), issue("reference"));
});

test("index source overlaps by revision and preserve authored order across syntax and repeated evaluations", () => {
	const text = "x💡abc";
	const digest = createHash("sha256").update(text).digest("hex");
	const span = (start: number, end: number) => ({ doc: "doc", digest, start, end });
	const base = artifact(known(0));
	const inspect = (id: string, start: number, end: number) =>
		({ ...fact(id, write(known(1))), source: span(start, end), term: "x" });
	const trace = compile({ ...base, sources: [{ id: "doc", text, digest, revision: "one" }],
		entities: [{ ...base.entities[0], source: span(0, 1), groupId: "inner" }],
		groups: [{ id: "outer", label: "All" }, { id: "inner", label: "One", parentId: "outer" }],
		terms: [{ id: "x", label: "x", form: "atom", origin: "author", children: [], source: span(1, 4) }],
		steps: [step("one", inspect("later", 3, 5)), step("two", inspect("earlier", 1, 4)),
			step("three", inspect("outside", 4, 6))], end: "complete",
		chapters: [{ id: "c", label: "Part", first: "one", last: "three" }],
		claims: [{ id: "x", text: "A", originId: "author", kind: "assertion",
			evidenceEventIds: ["outside", "later"], review: "unreviewed" }],
	});
	const target = { kind: "source" as const, span: span(1, 4) };
	const rows = trace.occurrences(target, 0);
	target.span.start = 0;
	assert.deepEqual(rows.items.map(r => "id" in r.target ? r.target.id : r.target.kind), ["source", "x", "later", "earlier"]);
	assert.deepEqual(rows.items[0].target, { kind: "source", span: span(1, 4) });
	assert.equal(trace.occurrences({ kind: "term", id: "x" }, 0).total, 4);
	assert.equal(trace.occurrences({ kind: "entity", id: "x" }, 0).total, 4);
	assert.equal(trace.occurrences({ kind: "group", id: "outer" }, 0).total, 4);
	assert.equal(trace.occurrences({ kind: "step", id: "one" }, 0).total, 2);
	assert.equal(trace.occurrences({ kind: "chapter", id: "c" }, 0).total, 6);
	assert.deepEqual(trace.occurrences({ kind: "claim", id: "x" }, 0).items.map(r => r.frame),
		["@initial", "one", "three"]);
	for (const s of [span(-1, 1), span(2, 4), span(0, 7), span(1, 1), span(0.5, 3), { ...span(0, 1), digest: "bad" }])
		assert.throws(() => trace.occurrences({ kind: "source", span: s }, 0), issue("reference"));
	for (const kind of ["term", "claim", "entity", "relation", "event", "chapter", "step", "group", "identity"] as const)
		assert.throws(() => trace.occurrences({ kind, id: "missing" }, 0), issue("reference"));
});

test("pin consumers stay distinct from asserted causes, with one result per matching fact", () => {
	const base = artifact(known(true));
	const from = { frame: "@initial", target: { kind: "port" as const, entity: "x", port: "input" } };
	const pin = { frame: "first", target: { kind: "pin" as const, event: "calc", pin: "output" } };
	const trace = compile({ ...base,
		entities: [{ ...base.entities[0], ports: [{ id: "input", label: "Input", path: [], side: "in" }] }],
		steps: [
			step("first", fact("calc", { type: "evaluate", operator: "both",
				inputs: [{ pin: "left", from }, { pin: "right", from }], outcome: "ok",
				output: { pin: "output", value: known(true) } }), fact("observe", write(known(true)))),
			step("second", { ...fact("branch", { type: "decide", condition: { pin: "q", from: pin },
				selected: "yes", rejected: [], outcome: "taken" }),
				links: [{ kind: "order", event: "calc" }, { kind: "cause", event: "observe" }] }),
		], end: "complete" });
	assert.deepEqual(trace.occurrences(from.target, 0).items.map(o => o.frame), ["@initial", "first", "first"]);
	assert.deepEqual(trace.occurrences(pin.target, 0).items.map(r => r.target.kind), ["pin", "event"]);
	assert.deepEqual(trace.occurrences({ kind: "event", id: "calc" }, 0).items.map(r => r.frame), ["first", "second"]);
	assert.deepEqual(trace.dependenciesOf("branch").map(e => e.id), ["calc", "observe"]);
	assert.deepEqual(trace.links("branch", "up", 0).items.map(l => l.kind), ["order", "cause", "data"]);
	assert.deepEqual(trace.causalEvidenceOf("branch").dependencies.map(e => e.id), ["observe"]);
	assert.equal(trace.causalEvidenceOf("calc").status, "unmodeled");
	assert.equal(trace.operands("branch")[0].pin, "q");
	assert.equal(trace.result("branch"), null);
	assert.throws(() => trace.occurrences({ ...pin.target, pin: "missing" }, 0), issue("reference"));
	assert.throws(() => trace.occurrences({ ...from.target, port: "other" }, 0), issue("reference"));
	assert.throws(() => trace.valueOf({ frame: "second", target: { kind: "event", id: "branch" } }), issue("reference"));
});

test("topology facts belong to both endpoints, while transfers retain only message phases", () => {
	const base = artifact(known(null));
	const trace = compile({ ...base,
		entities: [...base.entities, { id: "y", label: "Y", origin: "author" }],
		initialState: [...base.initialState, { entity: "y", value: known(1) }],
		relations: [{ id: "edge", origin: "author", from: address(), to: { entity: "y", path: [] } }],
		steps: [step("send", fact("msg", { type: "message", phase: "sent", relationId: "edge", messageId: "m" })),
			step("disconnect", fact("drop", { type: "topology", target: "relation", targetId: "edge", present: false }))],
		end: "complete" });
	for (const entity of ["x", "y"]) assert.deepEqual(trace.eventsFor(entity).map(f => f.id), ["msg", "drop"]);
	assert.deepEqual(trace.stateAt(1).presentRelationIds, ["edge"]);
	assert.deepEqual(trace.stateAt(2).presentRelationIds, []);
	assert.deepEqual(trace.transfersFor("edge").map(f => f.id), ["msg"]);
	assert.deepEqual(trace.occurrences({ kind: "relation", id: "edge" }, 0).items.map(r => r.frame),
		["@initial", "send", "disconnect"]);
	assert.deepEqual(trace.history("x"), []);
	assert.equal(trace.diff(1, 2)[0].before, true);
	assert.equal(trace.diff(1, 2)[0].after, false);
});

function diagnostic(input: unknown, code: string, pointer: string, expected: unknown) {
	const source = JSON.stringify(input);
	assert.throws(() => compileBytes(bytes(source)), (err: unknown) => {
		assert.ok(err instanceof SemanticError);
		assert.equal(err.issue.code, code);
		assert.equal(err.issue.pointer, pointer);
		assert.equal(source.slice(err.issue.start, err.issue.end), JSON.stringify(expected));
		return true;
	});
}

test("an unmatched sibling and duplicate owner identify the offending authored tokens", () => {
	const one = known(1);
	for (const [value, first, missing] of [
		[list(one), 0, 1],
		[known({ kind: "record", fields: [{ key: "a", cell: one }] }), "a", "b"],
		[known({ kind: "sparse", length: 5, entries: [{ index: 1, cell: one }] }), 1, 2],
	] as const) {
		const input = artifact(value, step("replace", fact("valid", write(one, first)), fact("invalid", write(one, missing))));
		diagnostic({ ...input, title: "💡" }, "reference", "/steps/0/events/1/action/at", address(missing));
	}
	const a = known(7, "left"), b = known(7, "right");
	diagnostic({ ...artifact(list(a, b), step("swap", fact("reverse", write(list(b, b))))),
		identities: [identity("left"), identity("right")] }, "identity",
		"/steps/0/events/0/action/value/value/items/1/identity", "right");
	diagnostic({ ...artifact(list(a, b), step("replace", fact("bad", write(b, 0)))),
		identities: [identity("left"), identity("right")] }, "identity",
		"/steps/0/events/0/action/value/identity", "right");
});

test("scope cycles are invalid even on unused declarations", () => {
	const pair = [{ ...identity("a"), scope: "b" }, { ...identity("b"), scope: "a" }];
	for (const seed of [known(0), list(known(0, "a"), known(1, "b"))])
		diagnostic({ ...artifact(seed), identities: pair }, "cycle", "/identities/1/scope", "a");
	diagnostic({ ...artifact(known(0)), identities: [{ ...identity("a"), scope: "a" }] },
		"cycle", "/identities/0/scope", "a");
	const chain = Array.from({ length: 10000 }, (_, i) => ({
		...identity("id" + i), scope: i < 9999 ? "id" + (i + 1) : undefined,
	}));
	assert.equal(compile({ ...artifact(known(0)), identities: chain }).frameCount, 1);
	assert.throws(() => compile({ ...artifact(known(0, "id0")), identities: chain }), issue("identity"));
});

test("message correlation preserves retries and gaps only on the original relation", () => {
	const message = (relationId: string, phase: string) => ({ type: "message", messageId: "checkout", relationId, phase });
	const model = (end: string) => ({
		...artifact(known(0), step("s", fact("one", message("r", "sent")), fact("retry", message("r", "sent"))),
			step("t", fact("last", message(end, "processed")))),
		relations: ["r", "other"].map(id => ({ id, origin: "author", from: address(), to: address() })),
	});
	assert.equal(compile(model("r")).frameCount, 3);
	diagnostic(model("other"), "reference", "/steps/1/events/0/action/messageId", "checkout");
});

test("earlier reads, conflicting writes and invocation failures retain authored diagnostic order", () => {
	const read = fact("bad", { type: "read", from: cell("@initial"), value: known(7) });
	const writes = [fact("a", write(known(1))), fact("b", write(known(2)))];
	const call = fact("enter", { type: "call", invocation: "frame", inputs: [] });
	const model = (...events: unknown[]) => ({ ...artifact(known(0), step("s", ...events)),
		identities: [identity("frame", "invocation")] });
	diagnostic(model(read, ...writes), "occurrence", "/steps/0/events/0/action/value", known(7));
	diagnostic(model(...writes, read), "conflict", "/steps/0/events/1/action/at", address());
	diagnostic(model(read, call), "occurrence", "/steps/0/events/0/action/value", known(7));
	assert.throws(() => compile(model(call, read)), issue("identity", "/steps/0/events/0/action"));
});

test("write paths fail in event order even when storage order differs or a later write conflicts", () => {
	const seed = list(known(1), known(2));
	const first = fact("first", write(known(3), 1, "missing"));
	for (const later of [write(known(4), 0, "missing"), write(known(4), 1), write(known(4))]) {
		const input = artifact(seed, step("edit", first, fact("later", later)));
		diagnostic(input, "reference", "/steps/0/events/0/action/at", address(1, "missing"));
	}
	for (const status of ["unknown", "uncomputed"]) {
		const input = artifact(list({ status }), step("edit", fact("bad", write(known(4), 0, 1))));
		diagnostic(input, "reference", "/steps/0/events/0/action/at", address(0, 1));
	}
});

test("an action mismatch precedes an invalid same-event link without changing dependency order", () => {
	const read = { ...fact("bad", { type: "read", from: cell("@initial"), value: known(7) }),
		links: [{ event: "bad", kind: "order" }] };
	diagnostic(artifact(known(0), step("s", read)), "occurrence", "/steps/0/events/0/action/value", known(7));
	const correct = { ...read, action: { type: "read", from: cell("@initial"), value: known(0) } };
	diagnostic(artifact(known(0), step("s", correct)), "order", "/steps/0/events/0/links/0", read.links[0]);
});

test("a shared field index never shares stale values or crosses a whole-record replacement", () => {
	const record = (keys: string[], n: number) => known({ kind: "record",
		fields: keys.map((key, i) => ({ key, cell: known(n + i) })) });
	const trace = compile(artifact(record(["a", "b"], 1),
		step("edit", fact("change", write(known(3), "a"))),
		step("replace", fact("swap", write(record(["b", "a"], 4)))),
		step("again", fact("final", write(known(6), "b")))));
	for (const [i, a, b] of [[3, 5, 6], [0, 1, 2], [2, 5, 4], [1, 3, 2]]) {
		assert.deepEqual({ ...trace.valueAt(i, "x", ["a"]) }, { status: "known", value: a });
		assert.deepEqual({ ...trace.valueAt(i, "x", ["b"]) }, { status: "known", value: b });
	}
});

const pointerTo = (id: string) => known({ kind: "reference", identity: id, path: [] });

function dormantPointer(before: unknown, after: unknown, effect: string, nested = false) {
	const wrap = (value: unknown) => nested ? list(value) : value;
	const initial = artifact(wrap(before), step("edit", fact("change", {
		...write(after, ...(nested ? [0] : [])), effect,
	})), step("show", fact("activate", { type: "topology", target: "entity", targetId: "x", present: true })));
	return { ...initial, identities: [identity("i"), identity("j")],
		entities: [{ ...initial.entities[0], initiallyPresent: false }, { id: "owners", origin: "author", label: "Owners" }],
		initialState: [...initial.initialState, { entity: "owners", value: list(known(1, "i"), known(2, "j")) }],
	};
}

for (const [effect, before, after, destination] of [
	["bind", known(null), pointerTo("i"), "i"],
	["rebind", pointerTo("i"), pointerTo("j"), "j"],
	["unbind", pointerTo("i"), known(null), null],
] as const) {
	test("inactive pointer " + effect + " uses storage without exposing a live reference", () => {
		for (const nested of [false, true]) {
			const trace = compile(dormantPointer(before, after, effect, nested));
			for (const frame of ["@initial", "edit"]) {
				assert.equal(trace.valueOf(cell(frame)).status, "absent");
				for (const id of ["i", "j"]) assert.equal(trace.referencesTo(id, frame).length, 0);
			}
			assert.equal(trace.history("x")[0].before.status, "absent");
			assert.equal(trace.history("x")[0].after.status, "absent");
			assert.equal(JSON.stringify(trace.valueOf(nested ? cell("show", 0) : cell("show"))), JSON.stringify(after));
			for (const id of ["i", "j"]) {
				const refs = trace.referencesTo(id, "show");
				assert.equal(refs.length, Number(id === destination));
				if (refs.length) assert.deepEqual(refs[0].to, { entity: "owners", path: [id === "i" ? 0 : 1] });
			}
		}
	});
}

test("inactive pointer effects reject a second bind, unchanged rebind and empty unbind", () => {
	for (const [effect, before, after] of [
		["bind", pointerTo("i"), pointerTo("i")], ["bind", pointerTo("i"), pointerTo("j")],
		["rebind", pointerTo("i"), pointerTo("i")], ["unbind", known(null), known(null)],
	] as const) diagnostic(dormantPointer(before, after, effect), "identity", "/steps/0/events/0/action/effect", effect);
});

test("invocation errors independent of the final owner map precede later staging conflicts", () => {
	const writes = [fact("a", write(known(1))), fact("b", write(known(2)))];
	const model = (...events: unknown[]) => ({ ...artifact(known(0), step("s", ...events)),
		identities: [identity("obj"), identity("inv", "invocation")] });
	for (const action of [
		{ type: "call", invocation: "obj", inputs: [] },
		{ type: "return", invocation: "obj", output: { pin: "out", value: known(0) } },
	]) {
		const bad = fact("bad", action);
		for (const input of [model(bad), model(bad, ...writes)])
			diagnostic(input, "identity", "/steps/0/events/0/action/invocation", "obj");
		diagnostic(model(...writes, bad), "conflict", "/steps/0/events/1/action/at", address());
	}
	const caller = fact("bad", { type: "call", invocation: "inv", caller: "obj", inputs: [] });
	diagnostic(model(caller, ...writes), "identity", "/steps/0/events/0/action/caller", "obj");
	const validKind = fact("start", { type: "call", invocation: "inv", inputs: [] });
	diagnostic(model(validKind, ...writes), "conflict", "/steps/0/events/2/action/at", address());
});
