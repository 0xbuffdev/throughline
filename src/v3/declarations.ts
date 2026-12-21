import { sha256Text } from "../sha256";
import { reject } from "./issue";
import type { Action, Artifact, Cell, Chapter, Fact, Occurrence, Operand, Span, Target } from "./model";

function index<T extends { readonly id: string }>(items: readonly T[] = []) {
	return new Map(items.map(item => [item.id, item]));
}

export function requireId<T>(map: ReadonlyMap<string, T>, id: string, path: string, at?: Occurrence): T {
	const item = map.get(id);
	if (item === undefined) reject("reference", path, at);
	return item;
}

// Cache the longest suffix, not just a visited bit. A reused subtree can still
// take a different parent over the maximum depth.
function depthCheck(graph: Map<string, { children: readonly string[]; path: string }>) {
	const active = new Set<string>();
	const heights = new Map<string, number>();
	function height(id: string, depth: number, path: string): number {
		if (active.has(id)) reject("cycle", path);
		if (depth > 32) reject("limit", path);
		const cached = heights.get(id);
		if (cached !== undefined) {
			if (cached + depth - 1 > 32) reject("limit", path);
			return cached;
		}
		const node = requireId(graph, id, path);
		active.add(id);
		let longest = 1;
		node.children.forEach((child, i) => {
			const at = node.path.endsWith("/children") ? node.path + "/" + i : node.path;
			longest = Math.max(longest, 1 + height(child, depth + 1, at));
		});
		active.delete(id);
		heights.set(id, longest);
		return longest;
	}
	for (const [id, node] of graph) height(id, 1, node.path);
}

function instant(text: string, pointer: string): bigint {
	const m = /^(\d{4})-(\d\d)-(\d\d)[Tt](\d\d):(\d\d):(\d\d)(?:\.(\d{1,9}))?([Zz]|[+-]\d\d:\d\d)$/.exec(text);
	if (!m) reject("order", pointer);
	const [, year, month, day, hour, minute, second, fraction = "", zone] = m;
	const d = new Date(0);
	d.setUTCFullYear(+year, +month - 1, +day);
	if (d.getUTCFullYear() !== +year || d.getUTCMonth() !== +month - 1 || d.getUTCDate() !== +day ||
		+hour > 23 || +minute > 59 || +second > 59) reject("order", pointer);
	let offset = 0;
	if (zone.length > 1) {
		const h = Number(zone.slice(1, 3)), min = Number(zone.slice(4));
		if (h > 23 || min > 59) reject("order", pointer);
		offset = (h * 60 + min) * (zone[0] === "-" ? -1 : 1);
	}
	d.setUTCHours(+hour, +minute - offset, +second);
	return BigInt(d.getTime()) * 1_000_000n + BigInt(fraction.padEnd(9, "0"));
}

/** Unique IDs are guaranteed by artifactShape. Build all lookup tables before
 * checking any references so forward declarations work in every category. */
export function declarations(a: Artifact) {
	const origins = index(a.origins);
	const sources = index(a.sources);
	const groups = index(a.groups);
	const identities = index(a.identities);
	const entities = index(a.entities);
	const relations = index(a.relations);
	const ports = new Map(a.entities.map(e => [e.id, index(e.ports)]));
	const terms = index(a.terms);
	const facts = new Map<string, { fact: Fact; frame: string; index: number }>();
	const frames = new Map([["@initial", 0]]);
	a.steps.forEach((step, i) => {
		frames.set(step.id, i + 1);
		for (const fact of step.events) facts.set(fact.id, { fact, frame: step.id, index: i + 1 });
	});

	function span(s: Span | undefined, path: string) {
		if (!s) return;
		const src = requireId(sources, s.doc, path + "/doc");
		const insidePair = (i: number) => /[\uDC00-\uDFFF]/.test(src.text.charAt(i));
		if (s.digest !== src.digest) reject("reference", path + "/digest");
		if (!Number.isSafeInteger(s.end) || s.end > src.text.length || insidePair(s.end))
			reject("reference", path + "/end");
		if (!Number.isSafeInteger(s.start) || s.start < 0 || s.start >= s.end || insidePair(s.start))
			reject("reference", path + "/start");
	}
	function verifyDigests() {
		a.sources?.forEach((source, i) => {
			if (sha256Text(source.text) !== source.digest) reject("hash", "/sources/" + i + "/digest");
		});
	}

	// Dormant state, recorded values and literals still name declared IDs.
	// Live ownership and pointer destinations depend on the replay boundary.
	const ownerSources = new WeakMap<Cell, { path: string; order: number }>();
	let order = 0;
	function cell(c: Cell, path: string) {
		if (c.status !== "known") return;
		if (c.identity) {
			requireId(identities, c.identity, path + "/identity");
			ownerSources.set(c, { path: path + "/identity", order: order++ });
		}
		const v = c.value;
		if (!v || typeof v !== "object") return;
		if (v.kind === "reference") requireId(identities, v.identity, path + "/value/identity");
		if (v.kind === "record") v.fields.forEach((f, i) => cell(f.cell, path + "/value/fields/" + i + "/cell"));
		if (v.kind === "sparse") v.entries.forEach((e, i) => cell(e.cell, path + "/value/entries/" + i + "/cell"));
		if (v.kind === "list") v.items.forEach((item, i) => cell(item, path + "/value/items/" + i));
	}
	function target(t: Target, path: string, at?: Occurrence) {
		const destination = !at;
		switch (t.kind) {
			case "cell":
			case "range":
				requireId(entities, t.at.entity, path + "/at/entity", at);
				if (t.kind === "range") {
					if (destination) reject("reference", path);
					if (!t.count) reject("reference", path + "/count", at);
				}
				return;
			case "port":
				requireId(requireId(ports, t.entity, path + "/entity", at), t.port, path + "/port", at);
				return;
			case "identity": requireId(identities, t.id, path + "/id", at); return;
			case "entity":
				if (!destination) reject("reference", path, at);
				requireId(entities, t.id, path + "/id");
				return;
			case "pin":
			case "event": {
				if (!at) reject("reference", path);
				const ref = t.kind === "pin" ? t.event : t.id;
				const event = requireId(facts, ref, path + (t.kind === "pin" ? "/event" : "/id"), at);
				const action = event.fact.action;
				if (t.kind === "pin") {
					if (("inputs" in action && action.inputs.some(i => i.pin === t.pin)) ||
						("output" in action && action.output.pin === t.pin) ||
						(action.type === "decide" && action.condition.pin === t.pin)) return;
					reject("reference", path + "/pin", at);
				}
				if (!("output" in action || "value" in action || ("payload" in action && action.payload)))
					reject("reference", path, at);
				return;
			}
			default: reject("reference", path, at);
		}
	}
	function occurrence(at: Occurrence, path: string) {
		if (!frames.has(at.frame)) reject("reference", path + "/frame", at);
		if (at.producer && !facts.has(at.producer)) reject("occurrence", path + "/producer", at);
		target(at.target, path + "/target", at);
	}
	function operand(o: Operand, path: string) {
		if ("from" in o) occurrence(o.from, path + "/from");
		else cell(o.literal, path + "/literal");
	}
	const messageRelations = new Map<string, string>();
	function actionRefs(action: Action, path: string) {
		if ("at" in action) requireId(entities, action.at.entity, path + "/at/entity");
		if (action.type === "call" && action.caller) requireId(identities, action.caller, path + "/caller");
		if (action.type === "decide") operand(action.condition, path + "/condition");
		if ("from" in action) occurrence(action.from, path + "/from");
		if ("inputs" in action) action.inputs.forEach((o, k) => operand(o, path + "/inputs/" + k));
		if ("invocation" in action) requireId(identities, action.invocation, path + "/invocation");
		if ("output" in action) cell(action.output.value, path + "/output/value");
		if ("payload" in action && action.payload) cell(action.payload, path + "/payload");
		if (action.type === "message") {
			const prior = messageRelations.get(action.messageId);
			if (prior !== undefined && prior !== action.relationId) reject("reference", path + "/messageId");
			requireId(relations, action.relationId, path + "/relationId");
			messageRelations.set(action.messageId, action.relationId);
		}
		if (action.type === "topology" && !(action.target === "entity" ? entities : relations).has(action.targetId))
			reject("reference", path + "/targetId");
		if (action.type === "transfer") target(action.to, path + "/to");
		if ("value" in action) cell(action.value, path + "/value");
		if ("via" in action && action.via) occurrence(action.via, path + "/via");
	}

	// Canonical property order within the static reference phase.
	const chapters = new Map<string, Chapter>();
	let first = 1;
	a.chapters?.forEach((c, i) => {
		const path = "/chapters/" + i;
		if (frames.get(c.first) !== first) reject("group", path + "/first");
		const last = frames.get(c.last);
		if (!last || last < first) reject("group", path + "/last");
		for (; first <= last; first++) chapters.set(a.steps[first - 1].id, c);
	});
	if (a.chapters?.length && first !== frames.size) reject("group", "/chapters");
	a.claims?.forEach((c, i) => {
		c.evidenceEventIds.forEach((id, j) => requireId(facts, id, "/claims/" + i + "/evidenceEventIds/" + j));
		requireId(origins, c.originId, "/claims/" + i + "/originId");
	});
	if ((a.steps.length === 0) !== (a.end === "static")) reject("group", "/end");
	a.entities.forEach((e, i) => {
		if (e.groupId) requireId(groups, e.groupId, "/entities/" + i + "/groupId");
		requireId(origins, e.origin, "/entities/" + i + "/origin");
		span(e.source, "/entities/" + i + "/source");
	});
	depthCheck(new Map((a.groups ?? []).map((g, i) => [g.id, {
		children: g.parentId ? [g.parentId] : [], path: "/groups/" + i + "/parentId",
	}])));
	a.identities?.forEach((id, i) => {
		requireId(origins, id.origin, "/identities/" + i + "/origin");
		if (id.scope) requireId(identities, id.scope, "/identities/" + i + "/scope");
	});
	// Scope chains have no 32-level term/group limit. Walk iteratively, including
	// declarations with no live owner, and identify the edge closing each cycle.
	const scopePaths = new Map((a.identities ?? []).map((id, i) => [id.id, "/identities/" + i + "/scope"]));
	const checked = new Set<string>();
	for (const id of identities.keys()) {
		const chain = new Set<string>();
		let cursor: string | undefined = id;
		while (cursor && !checked.has(cursor)) {
			chain.add(cursor);
			const next: string | undefined = identities.get(cursor)!.scope;
			if (next && chain.has(next)) reject("cycle", scopePaths.get(cursor)!);
			cursor = next;
		}
		for (const member of chain) checked.add(member);
	}
	a.initialState.forEach((seed, i) => {
		requireId(entities, seed.entity, "/initialState/" + i + "/entity");
		cell(seed.value, "/initialState/" + i + "/value");
	});
	if (a.initialState.length !== entities.size) reject("reference", "/initialState");
	a.relations.forEach((r, i) => {
		const path = "/relations/" + i;
		function endpoint(side: "from" | "to") {
			const end = r[side];
			requireId(entities, end.entity, path + "/" + side + "/entity");
			const id = side === "from" ? r.fromPort : r.toPort;
			if (!id) return;
			const p = requireId(ports.get(end.entity)!, id, path + "/" + side + "Port");
			if (p.side === (side === "from" ? "in" : "out") || p.path.length !== end.path.length ||
				p.path.some((key, j) => key !== end.path[j])) reject("reference", path + "/" + side + "Port");
		}
		endpoint("from");
		requireId(origins, r.origin, path + "/origin");
		endpoint("to");
	});
	a.steps.forEach((step, i) => {
		const path = "/steps/" + i;
		if (!step.events.length) reject("group", path + "/events");
		step.events.forEach((e, j) => {
			const p = path + "/events/" + j;
			actionRefs(e.action, p + "/action");
			if (e.actor) requireId(entities, e.actor, p + "/actor");
			e.links?.forEach((link, k) => requireId(facts, link.event, p + "/links/" + k + "/event"));
			requireId(origins, e.originId, p + "/originId");
			span(e.source, p + "/source");
			if (e.term) requireId(terms, e.term, p + "/term");
		});
		step.focusEntityIds?.forEach((id, j) => requireId(entities, id, path + "/focusEntityIds/" + j));
		if (step.time?.kind === "wall") {
			const start = instant(step.time.iso8601, path + "/time/iso8601");
			if (step.time.end && instant(step.time.end, path + "/time/end") < start)
				reject("order", path + "/time/end");
		}
	});
	const graph = new Map((a.terms ?? []).map((t, i) =>
		[t.id, { children: t.children, path: "/terms/" + i + "/children" }] as const));
	depthCheck(graph);
	a.terms?.forEach((t, i) => {
		requireId(origins, t.origin, "/terms/" + i + "/origin");
		span(t.source, "/terms/" + i + "/source");
	});
	return {
		entities, relations, facts, frames, chapters, ports, identities, ownerSources, groups, span, verifyDigests,
		origins, sources, terms, hasMessages: messageRelations.size > 0,
	};
}

export type Declarations = ReturnType<typeof declarations>;
