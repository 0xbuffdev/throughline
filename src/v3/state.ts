import type { Charge, CompilationBudget } from "./budget";
import { reject } from "./issue";
import { requireId, type Declarations } from "./declarations";
import type { Address, Artifact, Cell, Id, Path, Pointer, Segment, Write } from "./model";
import type { Snapshot } from "./selection";
import { indexFields, requireWritePath, selectionAt, withUpdatedFields } from "./selection";

type Edit = { children: Map<Segment, Edit>; value?: Cell; path: string };

// Disjoint writes share a prefix tree. Rebuild a touched container once, even
// when thousands of siblings change together. Membership changes at its parent.
function stage(roots: Map<string, Edit>, write: Write, path: string): void {
	const { entity } = write.at;
	const root = roots.get(entity) ?? { children: new Map<Segment, Edit>(), path };
	roots.set(entity, root);
	let node: Edit = root;
	for (const key of write.at.path) {
		if (node.value) reject("conflict", path);
		let child: Edit | undefined = node.children.get(key);
		if (!child) {
			child = { children: new Map(), path };
			node.children.set(key, child);
		}
		node = child;
	}
	if (node.value || node.children.size) reject("conflict", path);
	node.value = write.value;
}

function apply(cell: Cell, node: Edit, charge: Charge, sources: Declarations["ownerSources"]): Cell {
	if (node.value) return node.value;
	if (cell.status !== "known" || !cell.value || typeof cell.value !== "object") reject("reference", node.path);
	const value = cell.value;
	function edit(key: Segment, prior: Cell): Cell {
		const branch = node.children.get(key);
		if (!branch) return prior;
		node.children.delete(key);
		return apply(prior, branch, charge, sources);
	}
	let result: Cell;
	if (value.kind === "list") {
		charge(value.items.length, node.path);
		const items = Object.freeze(value.items.map((item, i) => edit(i, item)));
		result = { ...cell, value: Object.freeze({ ...value, items }) };
	} else if (value.kind === "record") {
		// Each visit reads an array slot, its key or index, and its cell.
		charge(3 * value.fields.length, node.path);
		const fields = Object.freeze(value.fields.map(entry => {
			const { key, cell } = entry;
			const next = edit(key, cell);
			return next === cell ? entry : Object.freeze({ key, cell: next });
		}));
		result = { ...cell, value: withUpdatedFields(value, fields) };
	} else if (value.kind === "sparse") {
		charge(3 * value.entries.length, node.path);
		const entries = Object.freeze(value.entries.map(entry => {
			const { index, cell } = entry;
			const next = edit(index, cell);
			return next === cell ? entry : Object.freeze({ index, cell: next });
		}));
		result = { ...cell, value: Object.freeze({ ...value, entries }) };
	} else reject("reference", node.path);
	// Matched branches were consumed above. Map order preserves authored order.
	for (const missing of node.children.values()) reject("reference", missing.path);
	const source = sources.get(cell);
	if (source) sources.set(result, source);
	return Object.freeze(result);
}

export type ReferenceSite = {
	readonly from: Address;
	readonly to: Address;
	readonly pointer: Pointer;
};

export type Boundary = Snapshot & {
	readonly references: ReadonlyMap<Id, readonly ReferenceSite[]>;
	readonly owners: ReadonlyMap<Id, Address>;
	readonly relations: ReadonlySet<Id>;
};

function ownersOf(
	frame: Snapshot, d: Declarations, retired: Set<Id>, path: string, charge: Charge,
) {
	const owners = new Map<Id, Address>();
	const ownerCells = new Map<Id, Cell>();
	const pointers: { from: Address; ref: Pointer }[] = [];
	const references = new Map<Id, ReferenceSite[]>();
	function visit(cell: Cell, entity: string, keys: Path) {
		charge(1, path);
		if (keys.length > 32) reject("limit", path);
		if (cell.status !== "known") return;
		if (cell.identity) {
			requireId(d.identities, cell.identity, path);
			const prior = ownerCells.get(cell.identity);
			if (prior || retired.has(cell.identity)) {
				// Storage traversal can encounter the new write before the old owner.
				const first = prior && d.ownerSources.get(prior);
				const second = d.ownerSources.get(cell);
				const later = first && (!second || first.order > second.order) ? first : second;
				reject("identity", later?.path ?? path);
			}
			charge(2 + keys.length, path);
			ownerCells.set(cell.identity, cell);
			owners.set(cell.identity, Object.freeze({ entity, path: Object.freeze(keys) }));
		}
		const v = cell.value;
		if (v === null || typeof v !== "object") return;
		if (v.kind === "reference") {
			charge(1 + keys.length, path);
			pointers.push({ from: Object.freeze({ entity, path: Object.freeze(keys) }), ref: v });
		}
		if (v.kind === "record") {
			indexFields(v, path, charge);
			for (const f of v.fields) visit(f.cell, entity, [...keys, f.key]);
		}
		if (v.kind === "list") v.items.forEach((item, i) => visit(item, entity, [...keys, i]));
		if (v.kind === "sparse") for (const e of v.entries) visit(e.cell, entity, [...keys, e.index]);
	}
	for (const [entity, cell] of frame.cells) if (cell) visit(cell, entity, []);
	// Declaration validation proved acyclicity. Every direct scope must
	// still have a live owner at this boundary.
	for (const id of owners.keys()) {
		const scope = d.identities.get(id)?.scope;
		if (scope && !owners.has(scope)) reject("identity", path);
	}
	const one = new Map([["commit", frame]]);
	for (const { from, ref } of pointers) {
		const address = owners.get(ref.identity);
		if (!address) reject("identity", path);
		charge(3 + address.path.length + ref.path.length, path);
		const at = Object.freeze({ entity: address.entity, path: Object.freeze([...address.path, ...ref.path]) });
		if (ref.port) {
			const port = d.ports.get(at.entity)?.get(ref.port);
			if (!port || port.path.length !== at.path.length || port.path.some((k, i) => k !== at.path[i]))
				reject("identity", path);
		}
		if (selectionAt(one, { frame: "commit", target: { kind: "cell", at } }, path, charge).status === "absent")
			reject("identity", path);
		const sites = references.get(ref.identity) ?? [];
		sites.push(Object.freeze({ from, to: at, pointer: ref }));
		references.set(ref.identity, sites);
	}
	for (const sites of references.values()) Object.freeze(sites);
	return { owners, references };
}

/** Storage survives deactivation. Only the private replay loop can publish a boundary. */
export function stateBuilder(a: Artifact, d: Declarations, { charge, expand }: CompilationBudget) {
	const stored = new Map(a.initialState.map(seed => [seed.entity, seed.value]));
	const live = new Set(a.entities.filter(e => e.initiallyPresent !== false).map(e => e.id));
	const edges = new Set(a.relations.filter(r => r.initiallyPresent !== false).map(r => r.id));
	const retired = new Set<Id>();
	let previous: Boundary | undefined;

	return function commit(index: number, beforeWrites = new Map<Id, Cell>()): Boundary {
		const path = index ? "/steps/" + (index - 1) : "/initialState";
		const writes = new Map<Id, Write>();
		const roots = new Map<Id, Edit>();
		const changed = new Set<string>();
		if (index) a.steps[index - 1].events.forEach(({ id, action }, j) => {
			const at = path + "/events/" + j + "/action";
			if (action.type === "write") {
				charge(2 + action.at.path.length, at);
				stage(roots, action, at + "/at");
				// Rebuilding visits storage order. Reject invalid paths here in
				// authored order, before a later edit can mask the failure.
				beforeWrites.set(id, requireWritePath(stored.get(action.at.entity)!, action.at.path, at + "/at", charge));
				writes.set(id, action);
			} else if (action.type === "topology") {
				const { target, targetId } = action;
				const key = target + "/" + targetId;
				if (changed.has(key)) reject("conflict", at);
				changed.add(key);
				const set = target === "entity" ? live : edges;
				if (action.present) set.add(targetId);
				else set.delete(targetId);
			}
		});
		for (const [id, node] of roots) stored.set(id, apply(stored.get(id)!, node, charge, d.ownerSources));
		// One boundary and its lists of event IDs, live entities and relations.
		const eventCount = index ? a.steps[index - 1].events.length : 0;
		charge(4 + 2 * (eventCount + edges.size + live.size) + writes.size + d.entities.size, path);
		for (const edge of edges) {
			const relation = d.relations.get(edge)!;
			if (!live.has(relation.from.entity) || !live.has(relation.to.entity)) reject("reference", path);
		}
		const cells = new Map<Id, Cell | undefined>();
		for (const id of d.entities.keys()) {
			const cell = live.has(id) ? stored.get(id) : undefined;
			if (cell) expand(cell, path);
			cells.set(id, cell);
		}
		const snapshot = { index, cells, writes, relations: new Set(edges) };
		const { owners, references } = ownersOf(snapshot, d, retired, path, charge);
		if (previous) for (const id of previous.owners.keys()) if (!owners.has(id)) retired.add(id);
		previous = { ...snapshot, owners, references };
		return previous;
	};
}
