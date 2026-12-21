import { requireId } from "./declarations";
import type { CompiledTrace } from "./inspection";
import { reject } from "./issue";
import type { Claim, Fact, FrameId, Id, Index, Occurrence, Target } from "./model";
import { projection, type Projection } from "./projection";
import { options, queryOccurrence, queryTarget } from "./query";

export type InspectionRequest = {
	readonly frameIndex: Index;
	readonly compareFromIndex?: Index;
	readonly eventId?: Id;
	readonly relationId?: Id;
	readonly claimId?: Id;
	/** A live value follows the cursor. A pin or event keeps its own frame. */
	readonly target?: Target;
	/** An exact historical selection, including an optional producer. */
	readonly pinned?: Occurrence;
};

function read(trace: CompiledTrace, p: Projection, at: Occurrence, cursor: Index) {
	p.lookup();
	const value = trace.valueOf(at);
	const ref = p.ref(at);
	if (trace.frameIndexOf(at.frame) > cursor) return Object.freeze({ ref, status: "pending" as const });
	return Object.freeze({ ref, status: value.status, value });
}

function selection(trace: CompiledTrace, p: Projection, request: InspectionRequest, from: FrameId, frame: FrameId) {
	const { target, pinned, frameIndex } = request;
	if (pinned !== undefined) {
		if (target !== undefined) reject("reference", "/pinned");
		return Object.freeze({ mode: "pinned" as const, current: read(trace, p, queryOccurrence(pinned), frameIndex) });
	}
	if (target === undefined) return;
	const t = queryTarget(target);
	if (t.kind === "event" || t.kind === "pin") {
		const own = trace.frameOfEvent(t.kind === "pin" ? t.event : t.id);
		return Object.freeze({ mode: "event" as const, current: read(trace, p, { target: t, frame: own }, frameIndex) });
	}
	const current = read(trace, p, { target: t, frame }, frameIndex);
	const previous = read(trace, p, { target: t, frame: from }, frameIndex);
	return Object.freeze({
		mode: "live" as const, current, previous,
		...(t.kind === "cell" ? {
			history: Object.freeze(trace.history(t.at.entity, t.at.path).filter(row => row.frameIndex <= frameIndex)),
		} : {}),
		...(t.kind === "identity" ? {
			location: trace.locationOf(t.id, frame), references: trace.referencesTo(t.id, frame),
		} : {}),
	});
}

/** Keep a claim's editorial status separate from the support visible so far.
 * Expand only a requested claim. An event may be cited by 1,000 claims. */
export function claimSummary(p: Projection, c: Claim, cursor: Index) {
	const citations = c.evidenceEventIds.length;
	const available = p.available(c.id, cursor);
	const pending = citations - available;
	const support: "none" | "pending" | "partial" | "complete" =
		!citations ? "none" : !available ? "pending" : pending ? "partial" : "complete";
	return Object.freeze({ id: c.id, text: c.text, kind: c.kind, review: c.review,
		originId: c.originId, citations, available, pending, support });
}

function support(p: Projection, c: Claim, cursor: Index) {
	const visible = c.evidenceEventIds.filter(id => {
		p.lookup();
		return p.d.facts.get(id)!.index <= cursor;
	});
	return Object.freeze({ ...claimSummary(p, c, cursor), origin: p.d.origins.get(c.originId)!,
		ref: p.at("@initial", { kind: "claim", id: c.id }),
		evidence: Object.freeze(visible.map(p.event)) });
}

function focus(trace: CompiledTrace, p: Projection, fact: Fact, cursor: Index) {
	const evidence = p.event(fact.id);
	const frame = evidence.ref.occurrence.frame;
	const { action } = fact;
	const causal = trace.causalEvidenceOf(fact.id);
	const inputs = trace.operands(fact.id).map(operand => {
		const pin = { frame, target: Object.freeze({ kind: "pin" as const, event: fact.id, pin: operand.pin }) };
		return Object.freeze({ pin: p.ref(pin), value: trace.valueOf(pin),
			from: "from" in operand ? p.ref(operand.from) : undefined });
	});
	const output = trace.result(fact.id);
	const from = "from" in action ? action.from : "via" in action ? action.via : undefined;
	const term = fact.term ? p.d.terms.get(fact.term) : undefined;
	return Object.freeze({
		evidence, inputs: Object.freeze(inputs),
		output: output && Object.freeze({ pin: p.at(frame, { kind: "pin", event: fact.id, pin: output.pin }),
			value: output.value }),
		...(from ? { capture: read(trace, p, from, evidence.frameIndex) } : {}),
		...(fact.source ? { source: p.source(fact.source) } : {}),
		...(term ? { term, ...(term.source ? { termSource: p.source(term.source) } : {}) } : {}),
		dependencies: Object.freeze(trace.dependenciesOf(fact.id).map(f => p.event(f.id))),
		causes: Object.freeze(causal.dependencies.map(f => p.event(f.id))),
		causality: causal.status, explanation: causal.explanation,
		claims: Object.freeze(trace.claimsForEvent(fact.id).map(c => claimSummary(p, c, cursor))),
	});
}

/** Explain one boundary using only recorded facts and committed states. */
export function projectInspection(trace: CompiledTrace, input: InspectionRequest) {
	const p = projection(trace);
	const request = options(input, ["frameIndex", "compareFromIndex", "eventId", "relationId", "claimId", "target", "pinned"]);
	const { frameIndex, eventId, relationId, claimId } = request;
	const frame = trace.frameIdAt(frameIndex);
	const from = request.compareFromIndex === undefined ? Math.max(0, frameIndex - 1) : request.compareFromIndex;
	const fromFrameId = trace.frameIdAt(from);
	const changes = trace.diff(from, frameIndex);
	const before = trace.stateAt(from), after = trace.stateAt(frameIndex);
	const step = frameIndex === 0 ? undefined : trace.artifact.steps[frameIndex - 1];
	const state = trace.artifact.entities.map(entity => Object.freeze({
		entity, before: before.values[entity.id], after: after.values[entity.id],
		ref: p.at(frame, { kind: "entity", id: entity.id }),
	}));
	const selected = selection(trace, p, request, fromFrameId, frame);
	const event = eventId === undefined ? undefined : requireId(p.d.facts, eventId, "/eventId");
	if (event && event.index > frameIndex) reject("order", "/eventId");
	const relation = relationId === undefined ? undefined : requireId(p.d.relations, relationId, "/relationId");
	const claim = claimId === undefined ? undefined : trace.artifact.claims?.find(c => c.id === claimId);
	if (claimId !== undefined && !claim) reject("reference", "/claimId");
	return Object.freeze({
		frameId: frame, frameIndex, fromFrameId, compareFromIndex: from, chapter: trace.chapterOf(frame),
		label: step?.label ?? "Initial state", note: step?.note, time: step?.time,
		state: Object.freeze(state), changes, selected,
		stepEvidence: Object.freeze((step?.events ?? []).map(f => p.event(f.id))),
		focused: event && focus(trace, p, event.fact, frameIndex),
		claim: claim && support(p, claim, frameIndex),
		relation: relation && Object.freeze({
			relation, ref: p.at(frame, { kind: "relation", id: relation.id }),
			present: after.presentRelationIds.includes(relation.id),
			phases: Object.freeze(trace.transfersFor(relation.id)
				.filter(f => p.d.facts.get(f.id)!.index <= frameIndex).map(f => p.event(f.id))),
		}),
	});
}

export type InspectionView = ReturnType<typeof projectInspection>;
