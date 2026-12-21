import { encodeJson } from "../canonical-json";
import { reject } from "./issue";
import type { Call, Cell, Content, Id, Occurrence, ReturnFact, Write } from "./model";
import type { Declarations } from "./declarations";
import type { Boundary } from "./state";

function pointer(cell: Cell) {
	if (cell.status !== "known") return undefined;
	const v = cell.value;
	return v && typeof v === "object" && v.kind === "reference" ? v : undefined;
}

// Only owner annotations disappear for a copy. Reference destinations are
// part of the value and must remain identical.
function withoutOwners(cell: Cell, owners: Set<Id>): Cell {
	if (cell.status !== "known") return cell;
	if (cell.identity) owners.add(cell.identity);
	let value: Content = cell.value;
	if (value && typeof value === "object") {
		if (value.kind === "list") value = { ...value, items: value.items.map(item => withoutOwners(item, owners)) };
		else if (value.kind === "record") value = { ...value, fields: value.fields.map(f =>
			({ key: f.key, cell: withoutOwners(f.cell, owners) })) };
		else if (value.kind === "sparse") value = { ...value, entries: value.entries.map(e =>
			({ index: e.index, cell: withoutOwners(e.cell, owners) })) };
	}
	return { status: "known", value };
}

export function verifyWrite(
	write: Write, path: string, before: Cell, previous: Boundary, current: Boundary | undefined,
	capture: (at: Occurrence, pointer: string) => Cell,
) {
	const { value, via, effect } = write;
	const source = via && capture(via, path + "/via");
	if (effect === "copy") {
		if (!source) reject("occurrence", path + "/via");
		const from = new Set<Id>(), to = new Set<Id>();
		if (encodeJson(withoutOwners(source, from)) !== encodeJson(withoutOwners(value, to)))
			reject("occurrence", path + "/value");
		for (const id of to) if (from.has(id)) reject("identity", path + "/value");
		return;
	}
	if (source && encodeJson(source) !== encodeJson(value)) reject("occurrence", path + "/value", via);
	if (!effect) return;
	if (effect === "move") {
		if (!source || value.status !== "known" || !value.identity) reject("identity", path);
		const prior = previous.owners.get(value.identity);
		if (!current) return; // A failed stage has no destination to inspect.
		const next = current.owners.get(value.identity);
		if (!prior || !next || encodeJson(prior) === encodeJson(next) ||
			encodeJson(next) !== encodeJson(write.at)) reject("identity", path);
		return;
	}
	const old = pointer(before);
	const next = pointer(value);
	if ((effect === "bind" && (old || !next)) || (effect === "unbind" && (!old || next)) ||
		(effect === "rebind" && (!old || !next || encodeJson(old) === encodeJson(next))))
		reject("identity", path + "/effect");
}

export function invocationTracker(d: Declarations) {
	const children = new Map<Id, Id>();
	const parents = new Map<Id, Id>();
	return (previous: Boundary, current: Boundary | undefined) => {
		const activated = new Set<Id>();
		const retired = new Set<Id>();
		const path = "/steps/" + previous.index;
		// Check each event in order, even when a later edit prevented staging.
		function check(a: Call | ReturnFact, p: string) {
			const id = a.invocation;
			if (d.identities.get(id)?.kind !== "invocation") reject("identity", p + "/invocation");
			if (a.type === "call") {
				if (previous.owners.has(id) || activated.has(id) || (current && !current.owners.has(id))) reject("identity", p);
				activated.add(id);
				if (a.caller) {
					if (d.identities.get(a.caller)?.kind !== "invocation" || !previous.owners.has(a.caller) ||
						children.has(a.caller) || (current && !current.owners.has(a.caller))) reject("identity", p + "/caller");
					parents.set(id, a.caller);
					children.set(a.caller, id);
				}
			} else {
				if (!previous.owners.has(id) || current?.owners.has(id) || children.has(id) || retired.has(id))
					reject("identity", p);
				retired.add(id);
			}
		}
		function finish() {
			if (!current) return;
			// Remove outstanding calls only after all checks. Event order inside
			// one commit must not let a caller return alongside its child.
			for (const id of previous.owners.keys()) {
				if (d.identities.get(id)?.kind === "invocation" && !current.owners.has(id) && !retired.has(id))
					reject("identity", path);
			}
			for (const id of current.owners.keys()) {
				if (d.identities.get(id)?.kind === "invocation" && !previous.owners.has(id) && !activated.has(id))
					reject("identity", path);
			}
			for (const id of retired) {
				const caller = parents.get(id);
				if (caller) children.delete(caller);
				parents.delete(id);
			}
		}
		return { check, finish };
	};
}
