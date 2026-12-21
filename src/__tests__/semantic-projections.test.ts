import assert from "node:assert/strict";
import { test } from "vitest";
import { EXAMPLES } from "../reference/semantic/index";
import { bindingsTrace } from "../reference/semantic/witnesses/bindings";
import { productsTrace } from "../reference/semantic/witnesses/products";
import { at, event, frame, model, statements } from "../reference/semantic/witnesses/facts";
import { known, seed } from "../reference/semantic/facts";
import {
	compileTrusted, projectInspection, projectView, SemanticError, type Artifact, type CompiledTrace,
	type Fact, type Message, type ViewRequest,
} from "../v3/index";

const checkout = compileTrusted(EXAMPLES.find(example => example.id === "checkout")!.artifact);

function network(...steps: Artifact["steps"][number][]): Artifact {
	const entities = ["a", "b", "c"].map(id => seed(id, known(null)));
	const base = model("network", "Trace explicit message phases", entities, steps);
	return {
		...base, end: steps.length ? "complete" : "static",
		groups: [{ id: "inner", label: "Inner", parentId: "outer" }, { id: "outer", label: "Outer" }],
		entities: base.entities.map(e => e.id === "c" ? e : { ...e, groupId: "inner" }),
		relations: ["inside", "left", "right"].map(id => ({
			id, origin: "author", from: { entity: "a", path: [] },
			to: { entity: id === "inside" ? "b" : "c", path: [] },
		})),
	};
}
const phase = (id: string, messageId: string, phase: Message["phase"]): Fact =>
	event(id, { type: "message", relationId: "inside", messageId, phase });
const sequence = (trace: CompiledTrace, frameIndex: number, eventOffset = 0) => {
	const view = projectView(trace, { frameIndex, kind: "sequence", eventOffset });
	assert.equal(view.kind, "sequence");
	return view;
};

test("native hints follow priority then declaration order and respect the state default", () => {
	const artifact = network(frame("step", "Step", phase("send", "one", "sent")));
	const choose = (views?: Artifact["views"]) => projectView(
		compileTrusted(views ? { ...artifact, views } : artifact), { frameIndex: 0 }).kind;
	const graph = { kind: "graph", priority: 1 } as const;
	const messages = { kind: "sequence", priority: 1 } as const;
	assert.equal(choose(), "state-table");
	assert.equal(choose([graph, messages]), "graph");
	assert.equal(choose([messages, graph]), "sequence");
	assert.equal(choose([graph, { ...messages, priority: 0 }]), "sequence");
	const fallback = projectView(compileTrusted(network()), { frameIndex: 0, kind: "sequence" });
	assert.equal(fallback.kind, "state-table");
	assert.match(fallback.diagnostic!, /message/);
});

test("standalone source, term and claim declarations survive without entities or playback", () => {
	const { sources, spans } = statements(["x"]);
	const trace = compileTrusted({ ...model("static", "Show x", [], []), end: "static", sources,
		terms: [{ id: "term", label: "x", origin: "author", form: "atom", children: [], source: spans[0] }],
		claims: [{ id: "text", text: "A symbol", kind: "assumption", review: "unreviewed",
			originId: "author", evidenceEventIds: [] }] });
	const view = projectView(trace, { frameIndex: 0, kind: "graph" });
	assert.equal(view.kind, "state-table");
	assert.equal(view.rows.length, 0);
	assert.equal(view.events.total, 0);
	assert.equal(view.terms[0].ref.occurrence.frame, "@initial");
	assert.equal(view.sources[0].text, "x");
	assert.equal(view.claims[0].citations, 0);
	const detail = projectInspection(trace, { frameIndex: 0, claimId: "text" });
	assert.equal(detail.claim?.evidence.length, 0);
	assert.equal(detail.label, "Initial state");
	assert.equal(detail.changes.length, 0);
});

test("sequence groups retries and gaps without inferring execution order within a commit", () => {
	const trace = compileTrusted(network(
		frame("first", "Reversed", phase("r", "same", "received"), phase("s", "same", "sent"),
			phase("ack", "gap", "acknowledged")),
		frame("second", "Repeat", phase("retry", "same", "sent"), phase("late", "gap", "sent"),
			event("seen", { type: "observation", at: { entity: "b", path: [] }, value: known(7) }))));
	assert.deepEqual(sequence(trace, 0).messages, []);
	assert.deepEqual(sequence(trace, 0).participants, []);
	assert.deepEqual(sequence(trace, 1).messages[1].unmodeled, ["sent", "received", "processed"]);
	const result = sequence(trace, 2);
	assert.equal(result.messages[0].counts.sent, 2);
	assert.deepEqual(result.events.items.map(item => "missingSentThroughStep" in item && item.missingSentThroughStep),
		[false, false, true, false, false, false]);
	assert.equal(result.events.total, 6);
	assert.deepEqual(result.messages[0].evidence.map(e => e.event.id), ["r", "s", "retry"]);
	assert.deepEqual({ ...trace.valueAt(2, "b") }, known(null));
	assert.equal(result.messages[1].evidence[0].ref.occurrence.frame, "first");
});

test("collapsed groups preserve internal topology removals and distinct parallel links", () => {
	const trace = compileTrusted(network(frame("remove", "Remove",
		event("down", { type: "topology", target: "relation", targetId: "inside", present: false }),
		event("off", { type: "topology", target: "entity", targetId: "b", present: false }))));
	const view = projectView(trace, { frameIndex: 1, kind: "graph", collapsedGroupIds: ["inner", "outer"],
		selectedEntityIds: ["b"] });
	assert.equal(view.kind, "graph");
	assert.deepEqual(view.nodes.map(n => n.entity.id), ["c"]);
	assert.deepEqual(view.edges.map(e => [e.from.kind, e.from.id, e.to.id, e.relation.id]),
		[["group", "outer", "c", "left"], ["group", "outer", "c", "right"]]);
	assert.equal(view.groups.length, 1);
	const group = view.groups[0];
	assert.deepEqual(group.members, ["a", "b"]);
	assert.deepEqual(group.present, ["a"]);
	assert.deepEqual(group.descendants, ["inner"]);
	assert.equal(group.selected, true);
	assert.equal(group.internal[0].present, false);
	assert.deepEqual(group.evidence.map(e => e.event.id), ["down", "off"]);
	assert.equal(trace.stateAt(0).presentRelationIds.length, 3);
});

test("an explicit send is distinct from later receipt and processing", () => {
	for (const [frameIndex, sends, phases] of [[7, 1, 1], [8, 0, 2]]) {
		const view = projectView(checkout, { frameIndex, kind: "graph" });
		assert.equal(view.kind, "graph");
		const edge = view.edges.find(e => e.relation.id === "charge")!;
		assert.equal(edge.sent.length, sends);
		assert.equal(edge.evidence.length, phases);
	}
});

test("inspection withholds future claim citations, distinguishes asserted causes and rejects future focus", () => {
	const options = { claimId: "providerAssumption", relationId: "charge" };
	const early = projectInspection(checkout, { frameIndex: 8, eventId: "providerCharged", ...options });
	assert.equal(early.claim?.pending, 2);
	assert.equal(early.claim?.evidence[0], early.focused?.evidence);
	assert.equal(early.relation?.phases.length, 3);
	assert.equal(early.focused?.evidence.origin.kind, "simulated");
	assert.equal(JSON.stringify(early).includes("providerDedup"), false);
	const retry = projectInspection(checkout, { frameIndex: 12, eventId: "chargeRetrySent", ...options });
	assert.deepEqual(retry.focused?.causes.map(e => e.event.id), ["workerTimeout"]);
	assert.equal(retry.claim?.pending, 1);
	assert.throws(() => projectInspection(checkout, { frameIndex: 8, eventId: "chargeRetrySent" }), SemanticError);
	assert.throws(() => projectInspection(checkout, { frameIndex: 8, compareFromIndex: 9 }), SemanticError);
});

test("an exact pin retains its original intermediate value while a live target follows the cursor", () => {
	const trace = compileTrusted(productsTrace([[2, 3]], [[4], [5]]));
	const target = { kind: "pin" as const, event: "add001", pin: "result" };
	const pending = projectInspection(trace, { frameIndex: 2, target }).selected!.current;
	assert.equal(pending.status, "pending");
	assert.equal("value" in pending, false);
	const sum = projectInspection(trace, { frameIndex: 5, target, eventId: "add001" });
	assert.equal(sum.selected?.current.ref.occurrence.frame, "sum001");
	assert.equal(sum.focused?.output?.pin.artifactSha256, trace.sha256);
	assert.deepEqual(sum.focused?.inputs.map(input => input.from?.occurrence.frame), ["sum000", "pair001"]);
	assert.equal(sum.focused?.causality, "unmodeled");
	assert.deepEqual(sum.focused?.dependencies.map(e => e.event.id), ["add000", "multiply001"]);
	assert.equal(sum.chapter?.id, "cell00");
	const read = projectInspection(trace, { frameIndex: 5, eventId: "write00", target: at("c", [0, 0]).target });
	assert.equal(read.focused?.capture?.ref.occurrence.producer, "add001");
	assert.equal(read.selected?.mode, "live");
	assert.equal(read.selected.previous.status, "uncomputed");
	assert.equal(read.selected.current.status, "known");
	assert.equal(read.selected.history?.[0].eventId, "write00");
});

test("source spans and direct references remain historical after retirement", () => {
	const trace = compileTrusted(bindingsTrace());
	const target = { kind: "identity" as const, id: "a" };
	const detail = projectInspection(trace, { frameIndex: 4, target, eventId: "increment" });
	assert.equal(detail.focused?.source?.text, "current.count = 2");
	assert.equal(detail.selected?.mode, "live");
	assert.equal(detail.selected.references?.length, 2);
	const retired = projectInspection(trace, { frameIndex: 8, target });
	assert.equal(retired.selected?.current.status, "absent");
	const pinned = projectInspection(trace, { frameIndex: 8, pinned: { target, frame: "mutate" } });
	assert.equal(pinned.selected?.current.status, "known");
	assert.equal(pinned.selected?.current.ref.occurrence.frame, "mutate");
});

test("projection rejects forged traces, accessors, unsafe selectors and unknown IDs", () => {
	let calls = 0;
	const trap = { get frameIndex() { calls++; return 0; } };
	assert.throws(() => projectView(checkout, trap), SemanticError);
	assert.throws(() => projectInspection(checkout, trap), SemanticError);
	const forged = { ...checkout, stateAt() { calls++; throw new Error(); } };
	assert.throws(() => projectView(forged, { frameIndex: 0 }), SemanticError);
	assert.throws(() => projectInspection(forged, { frameIndex: 0 }), SemanticError);
	const ids = ["api"];
	Object.defineProperty(ids, 0, { get() { calls++; return "api"; } });
	for (const request of [{ selectedEntityIds: ids }, { selectedEntityIds: ["api", "api"] },
		{ collapsedGroupIds: ["invalid"] }, { kind: "other" }, { extra: true }])
		assert.throws(() => projectView(checkout, { frameIndex: 0, ...request } as ViewRequest), SemanticError);
	assert.throws(() => projectInspection(checkout, { frameIndex: 1, target: at("api").target,
		pinned: at("api") }), SemanticError);
	assert.equal(calls, 0);
});

test("10,000 message events retain exact totals, order and endpoint evidence at page boundaries", () => {
	const facts = Array.from({ length: 10000 }, (_, i) => phase("e" + i, "one", "sent"));
	const trace = compileTrusted(network(frame("many", "Many", ...facts)));
	const first = sequence(trace, 1);
	assert.equal(first.events.next, 128);
	assert.equal(first.messages[0].counts.sent, 10000);
	const last = sequence(trace, 1, 9984);
	assert.equal(last.events.items.length, 16);
	assert.equal(last.events.items.at(-1)?.evidence.event.id, "e9999");
	assert.equal(last.events.next, null);
	assert.equal(sequence(trace, 1, 10000).events.items.length, 0);
	assert.throws(() => sequence(trace, 1, 10001), SemanticError);
});

test("every native view and inspection agrees with all reference frames in reverse order", () => {
	for (const { artifact } of EXAMPLES) {
		const trace = compileTrusted(artifact);
		for (let i = trace.frameCount - 1; i >= 0; i--) {
			const inspect = projectInspection(trace, { frameIndex: i });
			const table = projectView(trace, { frameIndex: i, kind: "state-table" });
			assert.equal(table.kind, "state-table");
			assert.deepEqual(table.rows.map(r => r.cell), inspect.state.map(r => r.after));
			assert.deepEqual(table.events.items, inspect.stepEvidence);
			assert.equal(table.frameId, inspect.frameId);
			assert(Object.isFrozen(table.rows) && Object.isFrozen(inspect.state));
			for (const entry of inspect.stepEvidence) {
				assert.equal(entry.ref.artifactSha256, trace.sha256);
				assert.equal(entry.ref.occurrence.frame, inspect.frameId);
				assert(Object.isFrozen(entry.ref.occurrence.target));
			}
		}
	}
});

test("claim summaries disclose available and pending citations on forward and reverse seeks", () => {
	const factorial = EXAMPLES.find(example => example.id === "factorial")!.artifact;
	const total = factorial.claims!.find(c => c.id === "total")!;
	const trace = compileTrusted({ ...factorial, claims: [
		{ ...total, evidenceEventIds: [...total.evidenceEventIds].reverse() },
		{ ...total, id: "uncited", evidenceEventIds: [] },
	] });
	for (const [frameIndex, available] of [[0, 0], [5, 1], [8, 5], [7, 3], [5, 1], [0, 0]]) {
		const table = projectView(trace, { frameIndex, kind: "state-table" });
		assert.equal(table.kind, "state-table");
		const [summary, empty] = table.claims;
		assert.equal(summary.review, "reviewed");
		assert.equal(summary.citations, 5);
		assert.equal(summary.pending, 5 - available);
		assert.equal(summary.available, available);
		assert.equal(summary.support, available === 5 ? "complete" : available ? "partial" : "pending");
		assert.equal(empty.support, "none");
		assert.equal(empty.available, 0);
		assert.equal(empty.pending, 0);
		assert.equal(JSON.stringify(summary).includes("factorialResult"), false);
		const detail = projectInspection(trace, { frameIndex, claimId: "total",
			...(frameIndex >= 5 ? { eventId: "return1" } : {}) });
		assert.equal(detail.claim?.pending, summary.pending);
		assert.equal(detail.claim?.evidence.length, available);
		if (frameIndex >= 5) assert.deepEqual(detail.focused?.claims[0], summary);
	}
});

test("claim summaries fit the projection budget when many claims cite the same events", () => {
	const events = Array.from({ length: 100 }, (_, i) => phase("e" + i, "m" + i, "sent"));
	const trace = compileTrusted({
		...network(frame("first", "First", ...events.slice(0, 40)), frame("last", "Last", ...events.slice(40))),
		claims: Array.from({ length: 1000 }, (_, i) => ({
			id: "claim" + i, text: "A claim", kind: "explanation", originId: "author", review: "reviewed",
			evidenceEventIds: events.map(e => e.id),
		})),
	});
	const view = projectView(trace, { kind: "state-table", frameIndex: 1 });
	assert.equal(view.kind, "state-table");
	assert.equal(view.claims.length, 1000);
	assert(view.claims.every(c => c.available === 40 && c.pending === 60));
	const detail = projectInspection(trace, { frameIndex: 1, eventId: "e0" });
	assert.deepEqual(detail.focused?.claims, view.claims);
});
