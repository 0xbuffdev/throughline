import { sha256Text } from "../sha256.js";
import { reject } from "./issue.js";
import type { Artifact, Chapter, Fact, Span, Term } from "./model.js";

function index<T extends { readonly id: string }>(items: readonly T[] = [], path: string) {
	const result = new Map<string, T>();
	for (const [i, item] of items.entries()) {
		if (result.has(item.id)) reject("duplicate", path + "/" + i + "/id");
		result.set(item.id, item);
	}
	return result;
}

export function requireId<T>(map: ReadonlyMap<string, T>, id: string, path: string): T {
	const item = map.get(id);
	if (item === undefined) reject("reference", path);
	return item;
}

function members(list: readonly string[], ids: ReadonlyMap<string, unknown>, path: string) {
	const seen = new Set<string>();
	list.forEach((id, i) => {
		if (seen.has(id)) reject("duplicate", path + "/" + i);
		requireId(ids, id, path + "/" + i);
		seen.add(id);
	});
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

function arity(term: Term): boolean {
	const n = term.children.length;
	switch (term.form) {
		case "atom": return n === 0;
		case "group": return n === 1;
		case "operator": return n >= 1;
		case "set": return true;
		default: return n === 2;
	}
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

export function declarations(a: Artifact) {
	const origins = index(a.origins, "/origins");
	const sources = index(a.sources, "/sources");
	const groups = index(a.groups, "/groups");
	const identities = index(a.identities, "/identities");
	const entities = index(a.entities, "/entities");
	const relations = index(a.relations, "/relations");
	const terms = index(a.terms, "/terms");
	const steps = index(a.steps, "/steps");
	index(a.chapters, "/chapters");
	index(a.claims, "/claims");
	if (!origins.size) reject("shape", "/origins");
	if (!(entities.size || terms.size || sources.size || a.claims?.length)) reject("shape", "");
	if ((steps.size === 0) !== (a.end === "static")) reject("group", "/end");

	function span(s: Span | undefined, path: string) {
		if (!s) return;
		const src = requireId(sources, s.doc, path + "/doc");
		const insidePair = (i: number) => /[\uDC00-\uDFFF]/.test(src.text.charAt(i));
		if (!Number.isSafeInteger(s.start) || !Number.isSafeInteger(s.end) || s.start < 0 ||
			s.digest !== src.digest || s.start >= s.end || s.end > src.text.length ||
			insidePair(s.start) || insidePair(s.end)) reject("reference", path);
	}
	function verifyDigests() {
		a.sources?.forEach((source, i) => {
			if (sha256Text(source.text) !== source.digest) reject("hash", "/sources/" + i + "/digest");
		});
	}
	const facts = new Map<string, { fact: Fact; frame: string; index: number }>();
	const frames = new Map([["@initial", 0]]);
	a.steps.forEach((step, i) => {
		frames.set(step.id, i + 1);
		const path = "/steps/" + i;
		if (!step.events.length) reject("group", path + "/events");
		step.events.forEach((fact, j) => {
			if (facts.has(fact.id)) reject("duplicate", path + "/events/" + j + "/id");
			facts.set(fact.id, { fact, frame: step.id, index: i + 1 });
		});
	});
	const chapters = new Map<string, Chapter>();
	let first = 1;
	a.chapters?.forEach((c, i) => {
		const last = frames.get(c.last);
		if (frames.get(c.first) !== first || !last || last < first) reject("group", "/chapters/" + i);
		for (; first <= last; first++) chapters.set(a.steps[first - 1].id, c);
	});
	if (a.chapters?.length && first !== steps.size + 1) reject("group", "/chapters");

	const ports = new Map(a.entities.map((e, i) => [e.id, index(e.ports, "/entities/" + i + "/ports")]));
	a.entities.forEach((e, i) => {
		requireId(origins, e.origin, "/entities/" + i + "/origin");
		if (e.groupId) requireId(groups, e.groupId, "/entities/" + i + "/groupId");
		span(e.source, "/entities/" + i + "/source");
	});
	a.relations.forEach((r, i) => {
		const path = "/relations/" + i;
		requireId(origins, r.origin, path + "/origin");
		for (const side of ["from", "to"] as const) {
			const end = r[side];
			requireId(entities, end.entity, path + "/" + side + "/entity");
			const id = side === "from" ? r.fromPort : r.toPort;
			if (!id) continue;
			const p = requireId(ports.get(end.entity)!, id, path + "/" + side + "Port");
			if (p.side === (side === "from" ? "in" : "out") || p.path.length !== end.path.length ||
				p.path.some((key, j) => key !== end.path[j])) reject("reference", path + "/" + side + "Port");
		}
	});
	depthCheck(new Map((a.groups ?? []).map((g, i) => [g.id, {
		children: g.parentId ? [g.parentId] : [], path: "/groups/" + i + "/parentId",
	}])));
	depthCheck(new Map((a.terms ?? []).map((t, i) => {
		const path = "/terms/" + i;
		requireId(origins, t.origin, path + "/origin");
		span(t.source, path + "/source");
		if (!arity(t)) reject("shape", path + "/children");
		return [t.id, { children: t.children, path: path + "/children" }];
	})));
	a.identities?.forEach((id, i) => {
		requireId(origins, id.origin, "/identities/" + i + "/origin");
		if (id.scope) requireId(identities, id.scope, "/identities/" + i + "/scope");
	});
	a.claims?.forEach((c, i) => {
		requireId(origins, c.originId, "/claims/" + i + "/originId");
		members(c.evidenceEventIds, facts, "/claims/" + i + "/evidenceEventIds");
	});
	a.steps.forEach((step, i) => {
		const path = "/steps/" + i;
		members(step.focusEntityIds ?? [], entities, path + "/focusEntityIds");
		if (step.time?.kind === "wall") {
			const start = instant(step.time.iso8601, path + "/time/iso8601");
			if (step.time.end && instant(step.time.end, path + "/time/end") < start)
				reject("order", path + "/time/end");
		}
		step.events.forEach((e, j) => {
			const p = path + "/events/" + j;
			requireId(origins, e.originId, p + "/originId");
			if (e.actor) requireId(entities, e.actor, p + "/actor");
			if (e.term) requireId(terms, e.term, p + "/term");
			span(e.source, p + "/source");
		});
	});
	return { entities, relations, facts, frames, chapters, ports, identities, groups, span, verifyDigests };
}

export type Declarations = ReturnType<typeof declarations>;
