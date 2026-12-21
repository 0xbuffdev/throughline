import { page } from "./history";
import { claimSummary } from "./inspect";
import type { CompiledTrace, StateSnapshot } from "./inspection";
import { reject } from "./issue";
import type { FrameId, Hint, Id, Index, Message, Relation } from "./model";
import { projection, type Evidence, type Projection } from "./projection";
import { idSet, options } from "./query";

export type ViewRequest = {
	readonly frameIndex: Index;
	readonly kind?: Hint["kind"];
	readonly selectedEntityIds?: readonly Id[];
	readonly collapsedGroupIds?: readonly Id[];
	readonly eventOffset?: Index;
};

type Context = {
	readonly trace: CompiledTrace;
	readonly p: Projection;
	readonly frame: FrameId;
	readonly index: Index;
	readonly state: StateSnapshot;
	readonly selected: Set<Id>;
	readonly offset: Index;
};

function rows({ trace, p, frame, state, selected, index }: Context) {
	const focus = new Set(trace.artifact.steps[index - 1]?.focusEntityIds);
	return trace.artifact.entities.map(entity => Object.freeze({
		entity, ref: p.at(frame, { kind: "entity", id: entity.id }),
		cell: state.values[entity.id], selected: selected.has(entity.id), focused: focus.has(entity.id),
	}));
}

function current({ trace, index, p, offset }: Context) {
	const result = page(trace.artifact.steps[index - 1]?.events ?? [], offset);
	return Object.freeze({ ...result, items: Object.freeze(result.items.map(f => p.event(f.id))) });
}

function table(context: Context, diagnostic?: string) {
	const { trace, frame, p } = context;
	const { sources, terms, claims } = trace.artifact;
	return Object.freeze({
		kind: "state-table" as const, frameId: frame, diagnostic,
		rows: Object.freeze(rows(context)), events: current(context),
		sources: sources ?? Object.freeze([]),
		terms: Object.freeze((terms ?? []).map(term => Object.freeze({
			term, ref: p.at("@initial", { kind: "term", id: term.id }),
		}))),
		claims: Object.freeze((claims ?? []).map(c => claimSummary(p, c, context.index))),
	});
}

const phases = ["sent", "received", "processed", "acknowledged"] as const;
type Correlation = {
	relation: Relation;
	counts: Record<Message["phase"], number>;
	evidence: Evidence[];
	firstSend?: Index;
};

/** Sequence order is authored order. Compare sends at whole step boundaries
 * so a reversed pair in an atomic step cannot manufacture a missing send. */
function sequence(context: Context) {
	const { trace, p, frame, index, offset } = context;
	const groups = new Map<Id, Correlation>();
	const participants = new Set<Id>();
	const timeline: Evidence[] = [];
	for (let i = 0; i < index; i++) {
		for (const fact of trace.artifact.steps[i].events) {
			const evidence = p.event(fact.id);
			timeline.push(evidence);
			const a = fact.action;
			if (a.type !== "message") continue;
			let group = groups.get(a.messageId);
			if (!group) {
				const relation = p.d.relations.get(a.relationId)!;
				participants.add(relation.from.entity);
				participants.add(relation.to.entity);
				group = { relation, counts: { sent: 0, received: 0, processed: 0, acknowledged: 0 }, evidence: [] };
				groups.set(a.messageId, group);
			}
			if (a.phase === "sent") group.firstSend ??= i + 1;
			group.counts[a.phase]++;
			group.evidence.push(evidence);
		}
	}
	const events = page(timeline, offset);
	const items = events.items.map(evidence => {
		const a = evidence.event.action;
		if (a.type !== "message") return Object.freeze({ evidence });
		const group = groups.get(a.messageId)!;
		return Object.freeze({ evidence, relation: group.relation,
			missingSentThroughStep: (group.firstSend ?? Infinity) > evidence.frameIndex });
	});
	const messages = Array.from(groups, ([messageId, group]) => Object.freeze({
		messageId, relation: group.relation, counts: Object.freeze(group.counts),
		unmodeled: Object.freeze(phases.filter(phase => !group.counts[phase])),
		evidence: Object.freeze(group.evidence),
	}));
	return Object.freeze({
		kind: "sequence" as const, frameId: frame,
		participants: Object.freeze(rows(context).filter(row => participants.has(row.entity.id))),
		messages: Object.freeze(messages), events: Object.freeze({ ...events, items: Object.freeze(items) }),
	});
}

type Endpoint = Readonly<{ kind: "entity" | "group"; id: Id }>;

function graph(context: Context, collapsed: Set<Id>) {
	const { trace, p, frame, state, index, selected } = context;
	const { artifact } = trace;
	const active = new Set(state.presentRelationIds);
	const present = new Set(state.presentEntityIds);
	const groups = artifact.groups ?? [];
	const members = new Map<Id, Id[]>(), subgroups = new Map<Id, Id[]>();
	const internals = new Map<Id, Relation[]>(), hidden = new Map<Id, Set<Id>>();
	const relationEvents = new Map<Id, Evidence[]>(), writes = new Map<Id, Evidence[]>();
	const endpoints = new Map<Id, Endpoint>();
	function append<T>(map: Map<Id, T[]>, id: Id, item: T) {
		const list = map.get(id) ?? [];
		list.push(item);
		map.set(id, list);
	}
	function ancestors(id?: Id) {
		const chain: Id[] = [];
		while (id) {
			chain.push(id);
			id = p.d.groups.get(id)!.parentId;
		}
		return chain.reverse();
	}
	const visible = groups.filter(group => {
		const chain = ancestors(group.parentId);
		for (const id of chain) append(subgroups, id, group.id);
		return !chain.some(id => collapsed.has(id));
	});
	for (const entity of artifact.entities) {
		const chain = ancestors(entity.groupId);
		for (const id of chain) append(members, id, entity.id);
		const group = chain.find(id => collapsed.has(id));
		endpoints.set(entity.id, group ? Object.freeze({ kind: "group", id: group }) :
			Object.freeze({ kind: "entity", id: entity.id }));
	}
	const facts = artifact.steps[index - 1]?.events ?? [];
	for (const fact of facts) {
		const a = fact.action;
		if (a.type === "write") append(writes, a.at.entity, p.event(fact.id));
		if (a.type === "message") append(relationEvents, a.relationId, p.event(fact.id));
		if (a.type === "topology" && a.target === "relation")
			append(relationEvents, a.targetId, p.event(fact.id));
	}
	// Preserve parallel relation identities even when both endpoints collapse.
	// Internal links stay discoverable with their own exact endpoint addresses.
	const edges = artifact.relations.flatMap(relation => {
		const from = endpoints.get(relation.from.entity)!;
		const to = endpoints.get(relation.to.entity)!;
		const evidence = relationEvents.get(relation.id) ?? [];
		if (from.kind === "group" && to.kind === "group" && from.id === to.id) {
			if (active.has(relation.id) || evidence.length) append(internals, from.id, relation);
			return [];
		}
		if (!active.has(relation.id)) return [];
		const sent = evidence.filter(({ event: { action } }) => action.type === "message" && action.phase === "sent");
		return [Object.freeze({ relation, from, to, ref: p.at(frame, { kind: "relation", id: relation.id }),
			evidence: Object.freeze(evidence), sent: Object.freeze(sent) })];
	});
	// Each member belongs to at most one visible collapsed group. Use the
	// indexed entity facts so reads, calls and aliases keep their provenance.
	for (const [id, endpoint] of endpoints) {
		if (endpoint.kind !== "group" || !index) continue;
		const ids = hidden.get(endpoint.id) ?? new Set<Id>();
		const events = trace.eventsFor(id);
		let lo = 0, hi = events.length;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			if (p.d.facts.get(events[mid].id)!.index < index) lo = mid + 1;
			else hi = mid;
		}
		for (; lo < events.length; lo++) {
			p.lookup();
			if (p.d.facts.get(events[lo].id)!.index !== index) break;
			ids.add(events[lo].id);
		}
		hidden.set(endpoint.id, ids);
	}
	const ordinal = new Map(facts.map((f, i) => [f.id, i]));
	const panels = visible.map(group => {
		const all = members.get(group.id) ?? [];
		const live = all.filter(id => present.has(id));
		const ids = Array.from(hidden.get(group.id) ?? []).sort((a, b) => ordinal.get(a)! - ordinal.get(b)!);
		return Object.freeze({
			group, ref: p.at(frame, { kind: "group", id: group.id }), collapsed: collapsed.has(group.id),
			descendants: Object.freeze(subgroups.get(group.id) ?? []),
			members: Object.freeze(all), present: Object.freeze(live), selected: all.some(id => selected.has(id)),
			internal: Object.freeze((internals.get(group.id) ?? []).map(relation =>
				Object.freeze({ relation, present: active.has(relation.id),
					ref: p.at(frame, { kind: "relation", id: relation.id }) }))),
			evidence: Object.freeze(ids.map(p.event)),
		});
	});
	const nodes = rows(context).filter(row => present.has(row.entity.id) &&
		endpoints.get(row.entity.id)!.kind === "entity").map(row => Object.freeze({
			...row, writes: Object.freeze(writes.get(row.entity.id) ?? []),
		}));
	return Object.freeze({ kind: "graph" as const, frameId: frame, nodes: Object.freeze(nodes),
		groups: Object.freeze(panels), edges: Object.freeze(edges), events: current(context) });
}

/** Native, plan-free evidence. A hint tie preserves declaration order.
 * Optional layout and rendering decisions cannot change the trace. */
export function projectView(trace: CompiledTrace, input: ViewRequest) {
	const p = projection(trace);
	const request = options(input, ["frameIndex", "kind", "selectedEntityIds", "collapsedGroupIds", "eventOffset"]);
	const { frameIndex: index, eventOffset: offset = 0 } = request;
	const frame = trace.frameIdAt(index);
	const selected = idSet(request.selectedEntityIds, p.d.entities, "/selectedEntityIds");
	const collapsed = idSet(request.collapsedGroupIds, p.d.groups, "/collapsedGroupIds");
	const context = { trace, p, frame, index, selected, offset, state: trace.stateAt(index) };
	const unavailable = (kind: Hint["kind"]) => {
		if (kind === "sequence" && !p.d.hasMessages) return "Sequence requires a recorded message phase.";
		if (kind === "graph" && !p.d.entities.size && !p.d.groups.size) return "Graph requires an entity or group.";
	};
	let kind = request.kind;
	if (kind === undefined) {
		let best = Infinity;
		for (const hint of trace.artifact.views ?? []) {
			if (hint.priority >= best || unavailable(hint.kind)) continue;
			kind = hint.kind;
			best = hint.priority;
		}
		kind ??= "state-table";
	}
	const reason = unavailable(kind);
	if (reason) return table(context, reason);
	switch (kind) {
		case "state-table": return table(context);
		case "sequence": return sequence(context);
		case "graph": return graph(context, collapsed);
		default: reject("reference", "/kind");
	}
}

export type ViewDescriptor = ReturnType<typeof projectView>;
