import type { Charge } from "./budget";
import { requireId, type Declarations } from "./declarations";
import { Intervals, PathIndex } from "./indexes";
import { reject } from "./issue";
import type {
	Address, Artifact, Claim, Fact, FrameId, Id, NamedTarget, Occurrence,
	RangeTarget, Relation, Span, Target,
} from "./model";
import { queryTarget } from "./query";
import { selectionPresent } from "./selection";
import type { Boundary } from "./state";

function row(frame: FrameId, target: Target): Occurrence {
	return Object.freeze({ frame, target: Object.freeze(target) });
}

export function page<T>(rows: readonly T[], offset: number) {
	if (!Number.isSafeInteger(offset) || Object.is(offset, -0) || offset < 0 || offset > rows.length) reject("reference", "/offset");
	const end = Math.min(rows.length, offset + 128);
	return Object.freeze({ items: Object.freeze(rows.slice(offset, end)), total: rows.length,
		next: end === rows.length ? null : end });
}

/** All category keys use validated Id segments, which cannot contain '/'. */
export function evidenceIndex(
	a: Artifact, d: Declarations, frames: ReadonlyMap<FrameId, Boundary>, charge: Charge,
) {
	// Attribute index work to the artifact, step or event that requested it.
	let pointer = "";
	const storage = new PathIndex<Occurrence>(charge);
	const sources = new Map<Id, Intervals<Occurrence>>();
	const byEntity = new Map<Id, Fact[]>();
	const messages = new Map<Id, Fact[]>();
	const relations = new Map<Id, Relation[]>();
	const claims = new Map<Id, Claim[]>();
	const named = new Map<string, Occurrence[]>();
	const order = new Map<Occurrence, number>();
	function append<T>(map: Map<Id, T[]>, id: Id, item: T) {
		const rows = map.get(id) ?? [];
		if (rows.at(-1) === item) return;
		charge(1, pointer);
		rows.push(item);
		map.set(id, rows);
	}
	function source(span: Span | undefined, occurrence: Occurrence) {
		if (!span) return;
		charge(1, pointer);
		const entries = sources.get(span.doc) ?? new Intervals<Occurrence>();
		entries.add(span.start, span.end, occurrence);
		sources.set(span.doc, entries);
	}
	function declare(kind: NamedTarget["kind"], id: Id, span?: Span) {
		const initial = row("@initial", { kind, id });
		charge(1, pointer);
		order.set(initial, order.size);
		append(named, kind + "/" + id, initial);
		source(span, initial);
	}
	for (const e of a.entities) declare("entity", e.id, e.source);
	for (const t of a.terms ?? []) declare("term", t.id, t.source);
	for (const g of a.groups ?? []) declare("group", g.id);
	for (const id of d.identities.keys()) declare("identity", id);
	for (const r of a.relations) {
		declare("relation", r.id);
		append(relations, r.from.entity, r);
		append(relations, r.to.entity, r);
	}
	for (const c of a.claims ?? []) {
		declare("claim", c.id);
		for (const event of c.evidenceEventIds) append(claims, event, c);
	}

	// Match each capture against its own boundary. A write can remove a prior
	// owner or alias and install a different one in the same atomic commit.
	const endpoints = new Map<FrameId, PathIndex<Id>>();
	function locations(frame: FrameId) {
		const state = frames.get(frame)!;
		if (!state.owners.size) return;
		let index = endpoints.get(frame);
		if (!index) {
			index = new PathIndex<Id>(charge);
			for (const [id, at] of state.owners) index.add(at, id, pointer);
			for (const [id, sites] of state.references)
				for (const site of sites) index.add(site.from, id, pointer);
			endpoints.set(frame, index);
		}
		return index;
	}
	function addresses(frame: FrameId) {
		const state = frames.get(frame)!;
		for (const [id, at] of state.owners) {
			const key = "identity/" + id;
			append(named, key, row(frame, { kind: "cell", at }));
			for (const { from } of state.references.get(id) ?? []) {
				if (from.entity === at.entity && from.path.length === at.path.length &&
					from.path.every((part, i) => part === at.path[i])) continue;
				append(named, key, row(frame, { kind: "cell", at: from }));
			}
		}
	}
	pointer = "/initialState";
	addresses("@initial");
	let prior = "@initial";
	for (const [i, step] of a.steps.entries()) {
		const stepPath = "/steps/" + i;
		pointer = stepPath;
		const frame = step.id;
		const chapter = d.chapters.get(frame);
		append(named, "step/" + frame, row(frame, { kind: "step", id: frame }));
		if (chapter) append(named, "chapter/" + chapter.id, row(frame, { kind: "step", id: frame }));
		for (const [j, fact] of step.events.entries()) {
			pointer = stepPath + "/events/" + j;
			const { id, action } = fact;
			const event = row(frame, { kind: "event", id });
			charge(1, pointer);
			order.set(event, order.size);
			const associate = (key: string) => append(named, key, event);
			const identity = (id: Id) => associate("identity/" + id);
			function entity(id: Id) {
				append(byEntity, id, fact);
				associate("entity/" + id);
				let group = d.entities.get(id)!.groupId;
				while (group) {
					associate("group/" + group);
					group = d.groups.get(group)!.parentId;
				}
			}
			function record(at: Address, when: FrameId, range?: RangeTarget, changes = false) {
				entity(at.entity);
				storage.add(at, event, pointer, range);
				const visit = () => charge(1, pointer);
				locations(when)?.visit(at, identity, range, visit);
				if (changes) locations(prior)?.visit(at, identity, range, visit);
			}
			function access(t: Target, when: FrameId) {
				switch (t.kind) {
					case "cell": record(t.at, when); break;
					case "range": record(t.at, when, t); break;
					case "port": record({ entity: t.entity, path: d.ports.get(t.entity)!.get(t.port)!.path }, when); break;
					case "identity": record(frames.get(when)!.owners.get(t.id)!, when); break;
					case "entity": entity(t.id); break;
					case "event": associate("event/" + t.id); break;
					case "pin":
						associate("event/" + t.event);
						associate("pin/" + t.event + "/" + t.pin);
						break;
				}
			}
			associate("event/" + id);
			associate("step/" + frame);
			if (chapter) associate("chapter/" + chapter.id);
			if (fact.actor) entity(fact.actor);
			if (fact.term) associate("term/" + fact.term);
			source(fact.source, event);
			for (const c of claims.get(id) ?? []) associate("claim/" + c.id);
			const inputs = "inputs" in action ? action.inputs : action.type === "decide" ? [action.condition] : [];
			function pin(pin: Id) {
				append(named, "pin/" + id + "/" + pin, row(frame, { kind: "pin", event: id, pin }));
			}
			for (const input of inputs) {
				pin(input.pin);
				if ("from" in input) access(input.from.target, input.from.frame);
			}
			if ("output" in action) pin(action.output.pin);
			if ("via" in action && action.via) access(action.via.target, action.via.frame);
			if ("from" in action) access(action.from.target, action.from.frame);
			if (action.type === "transfer") access(action.to, frame);
			if (action.type === "write" || action.type === "observation")
				record(action.at, frame, undefined, action.type === "write");
			if (action.type === "topology" && action.target === "entity")
				record({ entity: action.targetId, path: [] }, frame, undefined, true);
			if (action.type === "message" || (action.type === "topology" && action.target === "relation")) {
				const relation = d.relations.get(action.type === "message" ? action.relationId : action.targetId)!;
				if (action.type === "message") append(messages, relation.id, fact);
				associate("relation/" + relation.id);
				entity(relation.from.entity);
				entity(relation.to.entity);
			}
			if (action.type === "call" || action.type === "return") {
				const owners = frames.get(action.type === "call" ? frame : prior)!.owners;
				identity(action.invocation);
				entity(owners.get(action.invocation)!.entity);
				if (action.type === "call" && action.caller) {
					identity(action.caller);
					entity(owners.get(action.caller)!.entity);
				}
			}
		}
		pointer = stepPath;
		addresses(frame);
		prior = frame;
	}

	// Sorting and interval augmentation belong to compilation, never to an
	// arbitrary first query. Temporary ownership indexes can now be released.
	endpoints.clear();
	storage.build();
	for (const intervals of sources.values()) intervals.build();

	function occurrences(input: Target, offset: number) {
		const target = queryTarget(input);
		const hits = new Set<Occurrence>();
		let visits = 0;
		const match = (item: Occurrence) => hits.add(item);
		function visit() {
			if (++visits > 50_000) reject("limit", "/target");
		}
		let first: Occurrence | undefined;
		switch (target.kind) {
			case "source": {
				const s = target.span;
				d.span(s, "/target/span");
				first = row("@initial", target);
				sources.get(s.doc)?.visit(s.start, s.end - s.start, match, visit);
				break;
			}
			case "port": {
				const ports = requireId(d.ports, target.entity, "/target/entity");
				const port = requireId(ports, target.port, "/target/port");
				first = row("@initial", target);
				storage.visit({ entity: target.entity, path: port.path }, match, undefined, visit);
				break;
			}
			case "cell":
			case "range": {
				if (selectionPresent(frames, { target, frame: "@initial" })) first = row("@initial", target);
				storage.visit(target.at, match, target.kind === "range" ? target : undefined, visit);
				break;
			}
			case "pin":
				return page(requireId(named, "pin/" + target.event + "/" + target.pin, "/target"), offset);
			default:
				return page(requireId(named, target.kind + "/" + target.id, "/target"), offset);
		}
		const rows = [...hits].sort((x, y) => order.get(x)! - order.get(y)!);
		if (first) rows.unshift(first);
		return page(rows, offset);
	}

	return {
		occurrences,
		availableCitations(id: Id, cursor: number, lookup: () => void) {
			// The declaration is row zero. All subsequent rows are cited
			// events in replay order, regardless of the author's citation order.
			const rows = named.get("claim/" + id)!;
			let lo = 1, hi = rows.length;
			while (lo < hi) {
				lookup();
				const mid = Math.floor((lo + hi) / 2);
				if (d.frames.get(rows[mid].frame)! <= cursor) lo = mid + 1;
				else hi = mid;
			}
			return lo - 1;
		},
		eventsFor(id: Id) {
			requireId(d.entities, id, "/entity");
			return Object.freeze(byEntity.get(id) ?? []);
		},
		transfersFor(id: Id) {
			requireId(d.relations, id, "/relation");
			return Object.freeze(messages.get(id) ?? []);
		},
		relationsFor(id: Id) {
			requireId(d.entities, id, "/entity");
			return Object.freeze(relations.get(id) ?? []);
		},
		claimsForEvent(id: Id) {
			requireId(d.facts, id, "/event");
			return Object.freeze(claims.get(id) ?? []);
		},
	};
}
