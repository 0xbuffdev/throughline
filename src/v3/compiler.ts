import { compilationBudget, type Charge } from "./budget";
import { sha256Text } from "../sha256";
import { encodeJson } from "../canonical-json";
import { declarations, requireId } from "./declarations";
import { builderBytes } from "./builder";
import { decode, escapeKey } from "./decode";
import type { CompiledDocument, CompiledTrace } from "./inspection";
import { evidenceIndex, page } from "./history";
import { timeline } from "./timeline";
import { reject, SemanticError } from "./issue";
import type {
	Action, Artifact, Cell, FrameId, Id, Link, Occurrence, Operand, QueryCell,
} from "./model";
import { invocationTracker, verifyWrite } from "./lifecycle";
import { verifyCheck } from "./numeric";
import { registerTrace } from "./projection";
import { queryOccurrence } from "./query";
import { selectionAt } from "./selection";
import { artifactShape } from "./shape";
import { stateBuilder, type Boundary } from "./state";

function operands(action: Action): readonly Operand[] {
	if ("inputs" in action) return action.inputs;
	return action.type === "decide" ? Object.freeze([action.condition]) : Object.freeze([]);
}

function recorded(action: Action): Cell | undefined {
	if ("output" in action) return action.output.value;
	if ("value" in action) return action.value;
	if ("payload" in action) return action.payload;
	return undefined;
}

/** Strict artifact entry point. Keep all mutable construction indexes local
 * to this invocation, even when a later step or digest fails validation. */
export function compileBytes(bytes: Uint8Array): CompiledTrace {
	return decode(bytes, (root, canonical) => replay(artifactShape(root), canonical));
}

/** Internal authoring boundary for bare artifacts and plan-free envelopes.
 * A comparison or plan must wait for its own validator. Never drop a plan. */
export function compileDocument(bytes: Uint8Array, requireEnvelope = false): CompiledDocument {
	return decode(bytes, (root, canonical) => {
		if (!root || typeof root !== "object" || Array.isArray(root)) reject("shape", "");
		if ("comparisonVersion" in root) reject("unsupported", "/comparisonVersion");
		if (!("documentVersion" in root)) {
			if (requireEnvelope) reject("version", "/documentVersion");
			const trace = replay(artifactShape(root), canonical);
			return Object.freeze({ trace, documentJson: canonical, documentSha256: trace.sha256 });
		}
		if (!("artifact" in root)) {
			if (root.documentVersion !== 2) reject("version", "/documentVersion");
			reject("shape", "/artifact");
		}
		let trace: CompiledTrace;
		try {
			trace = replay(artifactShape(root.artifact), encodeJson(root.artifact));
		} catch (error) {
			if (!(error instanceof SemanticError)) throw error;
			throw new SemanticError({ ...error.issue, pointer: "/artifact" + error.issue.pointer });
		}
		if (root.documentVersion !== 2) reject("version", "/documentVersion");
		const binding = "artifactSha256" in root ? root.artifactSha256 : undefined;
		for (const key of [...new Set([...Object.keys(root), "artifactSha256"])].sort()) {
			if (key === "artifactSha256") {
				if (typeof binding !== "string" || !/^[a-f0-9]{64}$/.test(binding))
					reject("shape", "/artifactSha256");
			} else if (!["documentVersion", "artifact", "plan"].includes(key)) reject("shape", "/" + escapeKey(key));
		}
		if (binding !== trace.sha256) reject("hash", "/artifactSha256");
		if ("plan" in root) reject("unsupported", "/plan");
		return Object.freeze({ trace, documentJson: canonical, documentSha256: sha256Text(canonical) });
	}, "document");
}

/** Plain data from a trusted builder passes through the same version,
 * structural, replay and digest checks as a file. */
export function compileTrusted(input: unknown): CompiledTrace {
	return compileBytes(builderBytes(input));
}

function replay(artifact: Artifact, canonical: string): CompiledTrace {
	const d = declarations(artifact);
	const budget = compilationBudget();
	const { charge, expand } = budget;
	let edges = 0;
	const commit = stateBuilder(artifact, d, budget);
	const initial = commit(0);
	const frames = new Map<FrameId, Boundary>([["@initial", initial]]);
	const pins = new Map<Id, Map<Id, Cell>>();
	const up = new Map<Id, Link[]>();
	const down = new Map<Id, Link[]>();
	const fact = (id: Id) => requireId(d.facts, id, "/event").fact;
	const boundary = (frame: FrameId) => requireId(frames, frame, "/frame");

	function resolve(at: Occurrence, path: string, meter?: Charge): QueryCell {
		const { frame, target, producer } = at;
		const snapshot = requireId(frames, frame, path + "/frame");
		if (target.kind === "event" || target.kind === "pin") {
			const id = target.kind === "pin" ? target.event : target.id;
			const event = requireId(d.facts, id, path + "/target");
			if (event.frame !== frame || (producer !== undefined && producer !== id))
				reject("occurrence", path, at);
			const value = target.kind === "pin" ? pins.get(id)?.get(target.pin) : recorded(event.fact.action);
			if (!value) reject("reference", path + "/target", at);
			return value;
		}
		if (target.kind === "identity") {
			requireId(d.identities, target.id, path + "/target/id");
			const address = snapshot.owners.get(target.id);
			if (!address) {
				if (producer !== undefined) reject("occurrence", path + "/producer", at);
				return Object.freeze({ status: "absent" });
			}
			return selectionAt(frames, { ...at, target: { kind: "cell", at: address } }, path, meter);
		}
		if (target.kind === "port") {
			const ports = requireId(d.ports, target.entity, path + "/target/entity");
			const port = requireId(ports, target.port, path + "/target/port");
			const address = { entity: target.entity, path: port.path };
			return selectionAt(frames, { ...at, target: { kind: "cell", at: address } }, path, meter);
		}
		return selectionAt(frames, at, path, meter);
	}

	const checkCalls = invocationTracker(d);
	let previous = initial;
	artifact.steps.forEach((step, i) => {
		// Staging needs the entire step. A later staging or invocation error
		// must not mask an earlier invalid capture from a committed frame.
		let staged: Boundary | undefined;
		let failure: SemanticError | undefined;
		let stop = step.events.length;
		try {
			staged = commit(i + 1);
			checkCalls(step, previous, staged);
		} catch (error) {
			if (!(error instanceof SemanticError) || error.issue.code === "limit") throw error;
			failure = error;
			const match = /^\/steps\/(\d+)\/events\/(\d+)\//.exec(error.issue.pointer);
			if (match && Number(match[1]) === i) stop = Number(match[2]);
		}
		const current = staged;
		if (current) frames.set(step.id, current);
		for (let j = 0; j < stop; j++) {
			const event = step.events[j];
			const { id, action } = event;
			const base = "/steps/" + i + "/events/" + j;
			const path = base + "/action";
			const inputs = operands(action);
			const values = new Map<Id, Cell>();
			charge(1 + inputs.length + Number("output" in action), path);
			pins.set(id, values);
			const seen = new Set<string>();
			function link(kind: Link["kind"], source: Id, pointer: string, implicit: boolean) {
				const origin = requireId(d.facts, source, pointer);
				if (origin.index >= i + 1 || (kind === "control" && origin.fact.action.type !== "decide"))
					reject("order", pointer);
				const key = kind + "/" + source;
				if (seen.has(key)) {
					if (implicit) return;
					reject("duplicate", pointer);
				}
				seen.add(key);
				if (++edges > 40000) reject("limit", pointer);
				charge(2, pointer);
				const incoming = up.get(id) ?? [];
				const outgoing = down.get(source) ?? [];
				incoming.push(Object.freeze({ kind, event: source }));
				outgoing.push(Object.freeze({ kind, event: id }));
				up.set(id, incoming);
				down.set(source, outgoing);
			}
			const consumed: { source: Id; pointer: string }[] = [];
			function capture(at: Occurrence, pointer: string): Cell {
				const index = requireId(d.frames, at.frame, pointer + "/frame");
				if (index >= i + 1) reject("occurrence", pointer + "/frame", at);
				const value = resolve(at, pointer, charge);
				if (value.status === "absent") reject("occurrence", pointer, at);
				expand(value, pointer);
				const t = at.target;
				const source = t.kind === "pin" ? t.event : t.kind === "event" ? t.id : at.producer;
				if (source !== undefined) {
					charge(3, pointer);
					consumed.push({ source, pointer });
				}
				return value;
			}

			inputs.forEach((input, k) => {
				const p = action.type === "decide" ? path + "/condition" : path + "/inputs/" + k;
				values.set(input.pin, "literal" in input ? input.literal : capture(input.from, p + "/from"));
			});
			if ("output" in action) {
				values.set(action.output.pin, action.output.value);
			}

			switch (action.type) {
				case "check":
					// Reuse the two exact captured cells. Resolving again would
					// re-expand ranges and account for the same edge twice.
					verifyCheck(action, at => {
						const input = inputs.find(item => "from" in item && item.from === at)!;
						return values.get(input.pin)!;
					}, path);
					break;
				case "evaluate": {
					const status = action.outcome === "ok" ? "known" :
						action.outcome === "unknown" ? "unknown" : "uncomputed";
					if (action.output.value.status !== status) reject("occurrence", path + "/output/value");
					break;
				}
				case "decide": {
					const condition = values.get(action.condition.pin)!;
					const expected = condition.status === "unknown" ? "unknown" :
						condition.status === "known" && typeof condition.value === "boolean"
							? (condition.value ? "taken" : "denied") : undefined;
					if (expected !== action.outcome || (expected === "taken") !== (action.selected !== undefined) ||
						(action.selected && action.rejected.includes(action.selected))) reject("occurrence", path);
					break;
				}
				case "read": {
					const source = capture(action.from, path + "/from");
					if (d.frames.get(action.from.frame) !== previous.index) reject("occurrence", path + "/from/frame", action.from);
					if (encodeJson(source) !== encodeJson(action.value)) reject("occurrence", path + "/value", action.from);
					break;
				}
				case "write": {
					const target = { kind: "cell" as const, at: action.at };
					const frame = i === 0 ? "@initial" : artifact.steps[i - 1].id;
					const before = selectionAt(frames, { frame, target }, path, charge);
					verifyWrite(action, path, before, previous, current, capture);
					break;
				}
				case "message":
					if (action.phase === "sent" && (!previous.relations.has(action.relationId) ||
						(current && !current.relations.has(action.relationId)))) reject("occurrence", path);
					break;
				case "observation": break; // declared address checked before replay
				case "transfer": {
					if (encodeJson(capture(action.from, path + "/from")) !== encodeJson(action.payload))
						reject("occurrence", path + "/payload");
					if (!current) break;
					const dest = action.to;
					if (dest.kind === "entity") {
						if (!current.cells.get(dest.id)) reject("reference", path + "/to");
					} else if (!["cell", "port", "identity"].includes(dest.kind) ||
						resolve({ frame: step.id, target: dest }, path + "/to", charge).status === "absent")
						reject("reference", path + "/to");
					break;
				}
				case "topology": break; // checked by commit
				case "call": break; // checked by checkCalls
				case "return":
					if (action.via && encodeJson(capture(action.via, path + "/via")) !== encodeJson(action.output.value))
						reject("occurrence", path + "/output/value", action.via);
					break;
			}
			// Validate action before links in canonical key order. Index declared
			// links first, then exact consumptions in their original operand order.
			event.links?.forEach((l, k) => link(l.kind, l.event, base + "/links/" + k, false));
			for (const { source, pointer } of consumed) link("data", source, pointer, true);
		}
		if (!current || failure) throw failure;
		previous = current;
	});
	const history = evidenceIndex(artifact, d, frames, charge);
	const states = timeline(artifact, d, frames, charge);
	d.verifyDigests();

	const trace: CompiledTrace = Object.freeze({
		artifact,
		...history,
		eventById: fact,
		frameCount: frames.size,
		...states,
		referencesTo(id: Id, frame: FrameId) {
			requireId(d.identities, id, "/id");
			return boundary(frame).references.get(id) ?? Object.freeze([]);
		},
		serialize: () => canonical,
		sha256: sha256Text(canonical),
		valueOf: (at: Occurrence) => resolve(queryOccurrence(at), ""),
		locationOf(id: Id, frame: FrameId) {
			requireId(d.identities, id, "/id");
			return boundary(frame).owners.get(id) ?? null;
		},
		chapterOf(frame: FrameId) {
			boundary(frame);
			return d.chapters.get(frame) ?? null;
		},
		operands: (id: Id) => operands(fact(id).action),
		result(id: Id) {
			const action = fact(id).action;
			return "output" in action ? action.output : null;
		},
		dependenciesOf(id: Id) {
			fact(id);
			return Object.freeze(Array.from(new Set(up.get(id)?.map(l => l.event)), fact));
		},
		causalEvidenceOf(id: Id) {
			fact(id);
			const dependencies = Object.freeze((up.get(id) ?? []).filter(l => l.kind === "cause").map(l => fact(l.event)));
			return Object.freeze({
				status: dependencies.length ? "explicit" as const : "unmodeled" as const,
				dependencies,
				explanation: dependencies.length
					? "The artifact asserts these causes. Their validity has not been independently verified."
					: "The artifact records no explicit cause for this event.",
			});
		},
		links(id: Id, direction: "up" | "down", offset: number) {
			fact(id);
			if (direction !== "up" && direction !== "down") reject("reference", "/direction");
			return page((direction === "up" ? up : down).get(id) ?? [], offset);
		},
	});
	registerTrace(trace, d);
	return trace;
}
