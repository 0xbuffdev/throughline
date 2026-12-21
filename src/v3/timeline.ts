import type { Charge } from "./budget";
import { requireId, type Declarations } from "./declarations";
import { PathIndex } from "./indexes";
import { reject } from "./issue";
import type { Artifact, FrameId, Id, Path, QueryCell } from "./model";
import { queryPath } from "./query";
import { selectionAt } from "./selection";
import type { Boundary } from "./state";

type Change = {
	readonly frameId: FrameId;
	readonly frameIndex: number;
	readonly stepId: Id;
	readonly eventId: Id;
	readonly originId: Id;
};
export type WriteChange = Change & {
	readonly kind: "write";
	readonly entityId: Id;
	readonly path: Path;
	readonly before: QueryCell;
	readonly after: QueryCell;
};
export type PresenceChange = Change & {
	readonly kind: "presence";
	readonly target: "entity" | "relation";
	readonly targetId: Id;
	readonly before: boolean;
	readonly after: boolean;
};
export type StateChange = WriteChange | PresenceChange;

/** Preserve the index-based inspector alongside exact, ID-based occurrences.
 * Each change compares adjacent committed states, never an intermediate edit. */
export function timeline(
	a: Artifact, d: Declarations, frames: ReadonlyMap<FrameId, Boundary>, charge: Charge,
) {
	const keys = [...frames.keys()];
	const changes: StateChange[] = [];
	const ends = [0];
	const writes = new PathIndex<WriteChange>(charge);
	const order = new Map<Id, number>();

	function frame(index: number) {
		if (!Number.isSafeInteger(index) || Object.is(index, -0) || index < 0 || index >= keys.length) reject("reference", "/frameIndex");
		return keys[index];
	}
	function valueAt(index: number, entity: Id, path: Path = [], pointer?: string) {
		return selectionAt(frames, { frame: frame(index), target: { kind: "cell", at: { entity, path } } },
			pointer, pointer === undefined ? undefined : charge);
	}
	function presence(index: number, target: "entity" | "relation", id: Id) {
		const state = frames.get(keys[index])!;
		return target === "relation" ? state.relations.has(id) : state.cells.get(id) !== undefined;
	}

	for (const [i, step] of a.steps.entries()) {
		for (const [j, { id, originId, action }] of step.events.entries()) {
			if (action.type !== "write" && action.type !== "topology") continue;
			const base = { frameId: step.id, frameIndex: i + 1, stepId: step.id, eventId: id, originId };
			const pointer = "/steps/" + i + "/events/" + j + "/action";
			charge(2, pointer);
			if (action.type === "write") {
				const { entity, path } = action.at;
				const entry: WriteChange = Object.freeze({ ...base, kind: "write", entityId: entity, path,
					before: valueAt(i, entity, path, pointer), after: valueAt(i + 1, entity, path, pointer) });
				writes.add(action.at, entry, pointer);
				order.set(id, changes.length);
				changes.push(entry);
			} else {
				const { target, targetId } = action;
				changes.push(Object.freeze({ ...base, kind: "presence", target, targetId,
					before: presence(i, target, targetId), after: presence(i + 1, target, targetId) }));
			}
		}
		ends.push(changes.length);
	}

	return {
		frameIdAt: frame,
		frameIndexOf: (id: FrameId) => requireId(d.frames, id, "/frame"),
		frameOfEvent: (id: Id) => requireId(d.facts, id, "/event").frame,
		stateAt(index: number) {
			const state = frames.get(frame(index))!;
			const values: Record<Id, QueryCell> = Object.create(null);
			const present: Id[] = [];
			for (const [id, cell] of state.cells) {
				values[id] = cell ?? Object.freeze({ status: "absent" as const });
				if (cell) present.push(id);
			}
			return Object.freeze({
				values: Object.freeze(values),
				presentEntityIds: Object.freeze(present),
				presentRelationIds: Object.freeze(a.relations.filter(r => state.relations.has(r.id)).map(r => r.id)),
			});
		},
		valueAt(index: number, entity: Id, path: Path = []) {
			return valueAt(index, entity, queryPath(path));
		},
		diff(from: number, to: number) {
			frame(from);
			frame(to);
			if (from > to) reject("order", "/fromIndex");
			return Object.freeze(changes.slice(ends[from], ends[to]));
		},
		history(entity: Id, input?: Path) {
			requireId(d.entities, entity, "/entity");
			const path = input === undefined ? undefined : queryPath(input);
			const rows: WriteChange[] = [];
			writes.visit({ entity, path: path ?? [] }, entry => rows.push(entry));
			rows.sort((x, y) => order.get(x.eventId)! - order.get(y.eventId)!);
			if (path === undefined) return Object.freeze(rows);
			// Keep the authored location, but answer at the requested path.
			return Object.freeze(rows.map(row => Object.freeze({ ...row,
				before: valueAt(row.frameIndex - 1, entity, path),
				after: valueAt(row.frameIndex, entity, path),
			})));
		},
	};
}
