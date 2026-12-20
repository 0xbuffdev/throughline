import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "vitest";
import { EXAMPLES } from "../reference/semantic/index.js";
import { compileBytes, compileTrusted } from "../v3/compiler.js";
import type { Path } from "../v3/model.js";

// Pin the reference inputs independently of the compiler's own digest function.
const digests = new Map([
	["factorial", "cada9a4be25b330ca94a01a6fedf04d4a65a9b2ac954b02ef876a9c3c850b029"],
	["matrix", "26be2633972f074af3a1c14ae68f1e689e4dae3d1d9ffdde6efb646798a3f3e6"],
	["binary", "3b9016179f6cbc31ccb506d8dd16fa12aa82c5ac043f17fe7330568cd74775be"],
	["checkout", "fa975a5f4a2ea84c1a2b786d7ee3d71b1cc4fb836f429ee0c9669dac3f66d213"],
]);

function inspect(id: string) {
	const trace = compileTrusted(EXAMPLES.find(item => item.id === id)!.artifact);
	function value(frame: number, entity: string, ...path: Path) {
		const cell = trace.valueAt(frame, entity, path);
		assert.ok(cell.status === "known");
		return cell.value;
	}
	return { trace, value };
}

test("native references have stable bytes, detached editors and resolvable teaching evidence", () => {
	assert.deepEqual(EXAMPLES.map(e => e.id), [...digests.keys()]);
	assert.ok(Object.isFrozen(EXAMPLES));
	let frames = 0, facts = 0, writes = 0, claims = 0, questions = 0;
	for (const example of EXAMPLES) {
		const artifact = example.artifact;
		const trace = compileTrusted(artifact);
		const bytes = new TextEncoder().encode(trace.serialize());
		const replay = compileBytes(bytes);
		assert.equal(createHash("sha256").update(bytes).digest("hex"), digests.get(example.id));
		assert.equal(replay.sha256, trace.sha256);
		assert.equal(artifact.schemaVersion, 3);
		assert.equal(artifact.scope.objective, example.description);
		assert.equal(artifact.end, "complete");
		assert.deepEqual(artifact.initialState.map(s => s.entity), artifact.entities.map(e => e.id));
		assert.ok(Reflect.set(artifact.entities[0], "label", "Local edit"));
		assert.notEqual(example.artifact.entities[0].label, "Local edit");
		assert.equal(compileTrusted(example.artifact).sha256, trace.sha256);
		for (let i = trace.frameCount - 1; i >= 0; i--) {
			assert.deepEqual(replay.stateAt(i), trace.stateAt(i));
			assert.deepEqual(replay.diff(0, i), trace.diff(0, i));
			frames++;
		}
		for (const step of artifact.steps) {
			for (const event of step.events) {
				assert.deepEqual(replay.eventById(event.id), trace.eventById(event.id));
				assert.deepEqual(trace.dependenciesOf(event.id).map(f => f.id), (event.links ?? []).map(l => l.event));
				facts++;
			}
		}
		for (const claim of artifact.claims ?? []) {
			for (const id of claim.evidenceEventIds) assert.ok(trace.claimsForEvent(id).some(c => c.id === claim.id));
			claims++;
		}
		for (const q of example.questions) {
			assert.ok(q.evidenceEventIds.length && Object.isFrozen(q.evidenceEventIds));
			for (const id of q.evidenceEventIds) assert.equal(trace.eventById(id).id, id);
			questions++;
		}
		writes += trace.diff(0, trace.frameCount - 1).length;
	}
	assert.deepEqual([frames, facts, writes, claims, questions], [41, 67, 47, 7, 14]);
});

test("factorial retains each waiting caller, the base case and every return", () => {
	const { trace, value } = inspect("factorial");
	let product = 1;
	for (let frame = 0; frame <= 8; frame++) {
		const depth = Math.min(frame, 8 - frame);
		const stack = value(frame, "stack");
		assert.ok(stack && typeof stack === "object" && stack.kind === "list");
		assert.equal(stack.items.length, depth);
		for (let i = 0; i < depth; i++) {
			assert.equal(value(frame, "stack", i, "n"), 4 - i);
			assert.equal(value(frame, "stack", i, "waitingFor"), i === 3 ? null : 3 - i);
		}
		if (frame > 4) product *= frame - 4;
		assert.equal(value(frame, "returned"), frame > 4 ? product : null);
		assert.equal(value(frame, "result"), frame === 8 ? product : null);
	}
	assert.equal(product, 24);
	assert.equal(trace.history("stack", [3, "n"]).at(-1)?.after.status, "absent");
});

test("matrix terms match each independent row-column product and nested write", () => {
	const { trace, value } = inspect("matrix");
	const left = [[1, 2], [3, 4]], right = [[5, 6], [7, 8]];
	for (const [r, row] of left.entries()) for (const c of [0, 1]) {
		const frame = 1 + 2 * r + c;
		const products = row.map((entry, k) => entry * right[k][c]);
		const sum = products.reduce((total, term) => total + term, 0);
		assert.equal(value(0, "left", r, c), left[r][c]);
		assert.equal(value(0, "right", r, c), right[r][c]);
		assert.equal(value(frame, "terms", "row"), r);
		assert.equal(value(frame, "terms", "column"), c);
		products.forEach((term, k) => assert.equal(value(frame, "terms", "products", k), term));
		assert.equal(value(frame, "terms", "total"), sum);
		assert.equal(value(frame - 1, "result", r, c), 0);
		assert.equal(value(frame, "result", r, c), sum);
		assert.equal(value(4, "result", r, c), sum);
		assert.deepEqual(trace.history("result", [r, c]).map(h => h.eventId), ["write" + r + c]);
	}
});

test("binary carries propagate from the least significant end with a separate fifth bit", () => {
	const { value } = inspect("binary");
	let carry = 0;
	for (let bit = 0; bit < 4; bit++) {
		const a = (11 >> bit) & 1, b = (6 >> bit) & 1;
		assert.equal(value(0, "left", 3 - bit), a);
		assert.equal(value(0, "right", 3 - bit), b);
		const sum = a + b + carry;
		carry = sum >> 1;
		assert.equal(value(bit + 1, "sum", 4 - bit), sum & 1);
		assert.equal(value(bit + 1, "carry"), carry);
	}
	assert.equal(value(4, "decimal"), null);
	assert.equal(value(4, "sum", 0), 0);
	assert.equal(value(5, "sum", 0), carry);
	assert.equal(value(5, "decimal"), 11 + 6);
});

test("checkout keeps message phases, uncertain knowledge, repeated writes and local persistence distinct", () => {
	const { trace, value } = inspect("checkout");
	const phases = trace.transfersFor("charge").map(f => {
		assert.ok(f.action.type === "message");
		return [f.action.messageId, f.action.phase];
	});
	assert.deepEqual(phases, ["paymentFirst", "paymentRetry"].flatMap(id =>
		["sent", "received", "processed"].map(phase => [id, phase])));
	assert.equal(value(7, "provider", "count"), 0);
	for (let frame = 8; frame <= 20; frame++) assert.equal(value(frame, "provider", "count"), 1);
	for (let frame = 0; frame < 15; frame++) {
		const outcome = trace.valueAt(frame, "outcome");
		assert.ok(outcome.status === "unknown");
		assert.equal(outcome.reason, "no acknowledged provider result at worker");
	}
	const [charged, repeated] = trace.history("provider");
	assert.deepEqual([charged.eventId, repeated.eventId], ["providerCharged", "providerDedup"]);
	assert.deepEqual(repeated.before, repeated.after);
	assert.equal(value(13, "provider", "chargedKeys", 0), "pay-ord-1042");
	assert.deepEqual(trace.causalEvidenceOf("chargeRetrySent").dependencies.map(e => e.id), ["workerTimeout"]);
	assert.equal(trace.causalEvidenceOf("jobRetryReceived").status, "unmodeled");
	assert.equal(value(15, "outcome", "status"), "approved");
	assert.equal(value(15, "receipt", "status"), "unconfirmed");
	assert.equal(value(16, "receipt", "status"), "paid");
	assert.equal(value(16, "order", "status"), "awaiting_payment");
	assert.equal(value(17, "order", "status"), "paid");
	assert.equal(value(19, "customer", "checkoutStatus"), "submitted");
	assert.equal(value(20, "customer", "checkoutStatus"), "confirmed");
});
