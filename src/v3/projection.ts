import type { Declarations } from "./declarations";
import type { CompiledTrace } from "./inspection";
import { reject } from "./issue";
import type { Digest, Fact, FrameId, Id, Occurrence, Origin, Span, Target } from "./model";

type CountCitations = (id: Id, cursor: number, lookup: () => void) => number;

/** Only the completed compiler registers traces. Never invoke methods on a
 * structural lookalike, even when it carries a real artifact or digest. */
const registry = new WeakMap<CompiledTrace, { d: Declarations; availableCitations: CountCitations }>();

export function registerTrace(trace: CompiledTrace, d: Declarations, availableCitations: CountCitations) {
	registry.set(trace, { d, availableCitations });
}

export type Ref = {
	readonly side: "single";
	readonly artifactSha256: Digest;
	readonly occurrence: Occurrence;
};

export type Evidence = {
	readonly ref: Ref;
	readonly event: Fact;
	readonly frameIndex: number;
	readonly stepLabel: string;
	readonly origin: Origin;
};

export function projection(trace: CompiledTrace) {
	const { d, availableCitations } = registry.get(trace) ?? reject("reference", "/trace");
	const digest = trace.sha256;
	let remaining = 50_000;
	function lookup() {
		if (--remaining < 0) reject("limit", "/projection");
	}
	function ref(occurrence: Occurrence): Ref {
		return Object.freeze({ side: "single", artifactSha256: digest, occurrence: Object.freeze(occurrence) });
	}
	function at(frame: FrameId, target: Target): Ref {
		return ref({ frame, target: Object.freeze(target) });
	}
	const evidence = new Map<Id, Evidence>();
	function event(id: Id): Evidence {
		const cached = evidence.get(id);
		if (cached) return cached;
		lookup();
		const record = d.facts.get(id);
		if (!record) reject("reference", "/eventId");
		const result = Object.freeze({
			ref: at(record.frame, { kind: "event", id }), event: record.fact,
			frameIndex: record.index, stepLabel: trace.artifact.steps[record.index - 1].label,
			origin: d.origins.get(record.fact.originId)!,
		});
		evidence.set(id, result);
		return result;
	}
	function source(span: Span) {
		lookup();
		d.span(span, "/source");
		const document = d.sources.get(span.doc)!;
		return Object.freeze({ ref: at("@initial", { kind: "source", span }),
			document, text: document.text.slice(span.start, span.end) });
	}
	function available(id: Id, cursor: number) {
		return availableCitations(id, cursor, lookup);
	}
	return { d, lookup, ref, at, event, source, available };
}

export type Projection = ReturnType<typeof projection>;
