import { sha256Text } from "../v2/sha256.js";
import { encodeJson } from "../v2/validator.js";
import { declarations, requireId } from "./declarations.js";
import { decode } from "./decode.js";
import { storageHistory } from "./history.js";
import { reject } from "./issue.js";
import type {
	Action, Artifact, Cell, CellTarget, FrameId, Id, Link, Occurrence, Operand, QueryCell, RangeTarget,
} from "./model.js";
import { invocationTracker, verifyWrite } from "./lifecycle.js";
import { verifyCheck } from "./numeric.js";
import { selectionAt } from "./selection.js";
import { artifactShape } from "./shape.js";
import { stateBuilder, type Boundary, type Charge } from "./state.js";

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

function page<T>(rows: readonly T[], offset: number) {
	if (!Number.isSafeInteger(offset) || offset < 0 || offset > rows.length) reject("reference", "/offset");
	const end = Math.min(rows.length, offset + 128);
	return Object.freeze({ items: Object.freeze(rows.slice(offset, end)), total: rows.length,
		next: end === rows.length ? null : end });
}

/** Internal artifact entry point. Keep all mutable construction indexes local
 * to this invocation, even when a later step or digest fails validation. */
export function compileBytes(bytes: Uint8Array) {
	return decode(bytes, (root, canonical) => replay(artifactShape(root), canonical));
}

function replay(artifact: Artifact, canonical: string) {
	const d = declarations(artifact);
	let remaining = 8_000_000;
	let edges = 0;
	function charge(n: number, path: string) {
		if ((remaining -= n) < 0) reject("limit", path);
	}
	const commit = stateBuilder(artifact, d, charge);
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
		const current = commit(i + 1);
		frames.set(step.id, current);
		checkCalls(step, previous, current);
		step.events.forEach((event, j) => {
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
				if (origin.index >= current.index || (kind === "control" && origin.fact.action.type !== "decide"))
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
			event.links?.forEach((l, k) => link(l.kind, l.event, base + "/links/" + k, false));
			function capture(at: Occurrence, pointer: string): Cell {
				const index = requireId(d.frames, at.frame, pointer + "/frame");
				if (index >= current.index) reject("occurrence", pointer + "/frame", at);
				const value = resolve(at, pointer, charge);
				if (value.status === "absent") reject("occurrence", pointer, at);
				const t = at.target;
				const source = t.kind === "pin" ? t.event : t.kind === "event" ? t.id : at.producer;
				if (source !== undefined) link("data", source, pointer, true);
				return value;
			}

			if (inputs.length + Number("output" in action) > 64) reject("limit", path);
			inputs.forEach((input, k) => {
				const p = action.type === "decide" ? path + "/condition" : path + "/inputs/" + k;
				if (values.has(input.pin)) reject("duplicate", p + "/pin");
				values.set(input.pin, "literal" in input ? input.literal : capture(input.from, p + "/from"));
			});
			if ("output" in action) {
				if (values.has(action.output.pin)) reject("duplicate", path + "/output/pin");
				values.set(action.output.pin, action.output.value);
			}

			switch (action.type) {
				case "check":
					verifyCheck(action, capture, path);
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
					if (new Set(action.rejected).size !== action.rejected.length) reject("duplicate", path + "/rejected");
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
					requireId(d.relations, action.relationId, path + "/relationId");
					if (action.phase === "sent" && (!previous.relations.has(action.relationId) ||
						!current.relations.has(action.relationId))) reject("occurrence", path);
					break;
				case "observation":
					requireId(d.entities, action.at.entity, path + "/at/entity");
					break;
				case "transfer": {
					if (encodeJson(capture(action.from, path + "/from")) !== encodeJson(action.payload))
						reject("occurrence", path + "/payload");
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
		});
		previous = current;
	});
	const { matches, ...history } = storageHistory(artifact, d, frames, charge);
	d.verifyDigests();

	return Object.freeze({
		artifact,
		...history,
		eventById: fact,
		frameCount: frames.size,
		storageOccurrences(target: CellTarget | RangeTarget, offset: number) {
			const first: Occurrence = { target, frame: "@initial" };
			const value = selectionAt(frames, first);
			const rows = matches(target.at, target.kind === "range" ? target : undefined);
			if (value.status !== "absent") {
				const at = Object.freeze({ entity: target.at.entity, path: Object.freeze([...target.at.path]) });
				rows.unshift(Object.freeze({ target: Object.freeze({ ...target, at }), frame: "@initial" }));
			}
			return page(rows, offset);
		},
		sha256: sha256Text(canonical),
		valueOf: (at: Occurrence) => resolve(at, ""),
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
		links(id: Id, direction: "up" | "down", offset: number) {
			fact(id);
			if (direction !== "up" && direction !== "down") reject("reference", "/direction");
			return page((direction === "up" ? up : down).get(id) ?? [], offset);
		},
	});
}
