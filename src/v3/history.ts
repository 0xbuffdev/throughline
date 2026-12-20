import type { Declarations } from "./declarations.js";
import { requireId } from "./declarations.js";
import { reject } from "./issue.js";
import type { Address, Artifact, Claim, Fact, Id, Occurrence, Path, RangeTarget, Relation, Segment } from "./model.js";
import type { Boundary, Charge } from "./state.js";

type Access = {
	readonly order: number;
	readonly path: Path;
	readonly range?: RangeTarget;
	readonly event: Occurrence;
};

class Branch {
	readonly children = new Map<Segment, Branch>();
	readonly exact: Access[] = [];
	readonly below: Access[] = [];
}

function contains(range: RangeTarget, key: Segment): boolean {
	return typeof key === "number" && key >= range.start && key - range.start < range.count;
}

// At a shared path compare intervals without adding possibly huge endpoints.
function overlaps(access: Access, path: Path, range?: RangeTarget): boolean {
	if (access.path.length < path.length)
		return !access.range || contains(access.range, path[access.path.length]);
	if (path.length < access.path.length)
		return !range || contains(range, access.path[path.length]);
	if (!range || !access.range) return true;
	return contains(range, access.range.start) || contains(access.range, range.start);
}

/** SC-05 storage history. Index only actual addresses. No expansion over holes,
 * and no scan of unrelated events when a reader asks for a nested field.
 */
export function storageHistory(
	a: Artifact, d: Declarations, frames: ReadonlyMap<string, Boundary>, charge: Charge,
) {
	const roots = new Map<string, Branch>();
	const byEntity = new Map<string, Fact[]>();
	const messages = new Map<string, Fact[]>();
	const relations = new Map<string, Relation[]>();
	const claims = new Map<string, Claim[]>();
	function append<T>(map: Map<Id, T[]>, id: Id, item: T) {
		const rows = map.get(id) ?? [];
		if (rows.at(-1) === item) return;
		charge(1, "");
		rows.push(item);
		map.set(id, rows);
	}
	for (const r of a.relations) {
		append(relations, r.from.entity, r);
		append(relations, r.to.entity, r);
	}
	for (const c of a.claims ?? []) for (const event of c.evidenceEventIds) append(claims, event, c);
	let order = 0;
	for (const { fact, frame, index } of d.facts.values()) {
		const { id, action } = fact;
		const event: Occurrence = Object.freeze({ frame, target: Object.freeze({ kind: "event", id }) });
		order++;
		function record(at: Address, range?: RangeTarget) {
			append(byEntity, at.entity, fact);
			const access: Access = range ? { order, path: at.path, range, event } : { order, path: at.path, event };
			charge(at.path.length + 2, "/steps");
			let node = roots.get(at.entity);
			if (!node) {
				node = new Branch();
				roots.set(at.entity, node);
			}
			for (const key of at.path) {
				node.below.push(access);
				let child: Branch | undefined = node.children.get(key);
				if (!child) {
					child = new Branch();
					node.children.set(key, child);
				}
				node = child;
			}
			node.exact.push(access);
		}
		if (fact.actor) append(byEntity, fact.actor, fact);
		if (action.type === "write" || action.type === "observation") record(action.at);
		if (action.type === "topology" && action.target === "entity") record({ entity: action.targetId, path: [] });
		if (action.type === "message") {
			const relation = d.relations.get(action.relationId)!;
			append(messages, relation.id, fact);
			append(byEntity, relation.from.entity, fact);
			append(byEntity, relation.to.entity, fact);
		}
		if (action.type === "call" || action.type === "return") {
			const prior = index === 1 ? "@initial" : a.steps[index - 2].id;
			const owners = frames.get(action.type === "call" ? frame : prior)!.owners;
			append(byEntity, owners.get(action.invocation)!.entity, fact);
			if (action.type === "call" && action.caller)
				append(byEntity, owners.get(action.caller)!.entity, fact);
		}
		if (action.type === "read" || action.type === "transfer") {
			const t = action.from.target;
			if (t.kind === "cell" || t.kind === "range") record(t.at, t.kind === "range" ? t : undefined);
			if (t.kind === "port") record({ entity: t.entity, path: d.ports.get(t.entity)!.get(t.port)!.path });
			if (t.kind === "identity") record(frames.get(action.from.frame)!.owners.get(t.id)!);
			if (action.type === "transfer") {
				const dest = action.to;
				if (dest.kind === "cell") append(byEntity, dest.at.entity, fact);
				if (dest.kind === "port") append(byEntity, dest.entity, fact);
				if (dest.kind === "entity") append(byEntity, dest.id, fact);
				if (dest.kind === "identity") append(byEntity, frames.get(frame)!.owners.get(dest.id)!.entity, fact);
			}
		}
	}

	function matches(at: Address, range?: RangeTarget) {
		const hits: Access[] = [];
		let node = roots.get(at.entity);
		function collect(items: readonly Access[]) {
			for (const item of items) if (overlaps(item, at.path, range)) hits.push(item);
		}
		for (const key of at.path) {
			if (!node) break;
			collect(node.exact);
			node = node.children.get(key);
		}
		if (node) {
			collect(node.exact);
			collect(node.below);
		}
		return hits.sort((x, y) => x.order - y.order).map(hit => hit.event);
	}
	return {
		matches,
		eventsFor(id: string) {
			requireId(d.entities, id, "/entity");
			return Object.freeze(byEntity.get(id) ?? []);
		},
		transfersFor(id: string) {
			requireId(d.relations, id, "/relation");
			return Object.freeze(messages.get(id) ?? []);
		},
		relationsFor(id: string) {
			requireId(d.entities, id, "/entity");
			return Object.freeze(relations.get(id) ?? []);
		},
		claimsForEvent(id: string) {
			requireId(d.facts, id, "/event");
			return Object.freeze(claims.get(id) ?? []);
		},
	};
}
