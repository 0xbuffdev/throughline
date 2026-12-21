import type {
	Address, Artifact, Chapter, Claim, Digest, Fact, FrameId, Id, Index, Link, Occurrence,
	Operand, Output, Path, QueryCell, Relation, Target,
} from "./model";
import type { ReferenceSite } from "./state";
import type { StateChange, WriteChange } from "./timeline";

export type Page<T> = {
	readonly items: readonly T[];
	readonly total: number;
	readonly next: Index | null;
};

export type StateSnapshot = {
	readonly values: Readonly<Record<Id, QueryCell>>;
	readonly presentEntityIds: readonly Id[];
	readonly presentRelationIds: readonly Id[];
};

export type CausalEvidence = {
	readonly status: "explicit" | "unmodeled";
	readonly dependencies: readonly Fact[];
	readonly explanation: string;
};

/** Frame zero is the declared initial state. All other indices denote
 * complete atomic steps. Recorded links never imply an additional cause. */
export type Inspection = {
	readonly frameCount: number;
	readonly frameIdAt: (index: Index) => FrameId;
	readonly frameIndexOf: (frame: FrameId) => Index;
	readonly frameOfEvent: (event: Id) => FrameId;
	readonly stateAt: (index: Index) => StateSnapshot;
	readonly valueAt: (index: Index, entity: Id, path?: Path) => QueryCell;
	readonly diff: (from: Index, to: Index) => readonly StateChange[];
	readonly history: (entity: Id, path?: Path) => readonly WriteChange[];
	readonly eventById: (event: Id) => Fact;
	readonly eventsFor: (entity: Id) => readonly Fact[];
	readonly transfersFor: (relation: Id) => readonly Fact[];
	readonly relationsFor: (entity: Id) => readonly Relation[];
	readonly claimsForEvent: (event: Id) => readonly Claim[];
	readonly dependenciesOf: (event: Id) => readonly Fact[];
	readonly causalEvidenceOf: (event: Id) => CausalEvidence;
	readonly valueOf: (at: Occurrence) => QueryCell;
	readonly locationOf: (identity: Id, frame: FrameId) => Address | null;
	readonly referencesTo: (identity: Id, frame: FrameId) => readonly ReferenceSite[];
	readonly occurrences: (target: Target, offset: Index) => Page<Occurrence>;
	readonly operands: (event: Id) => readonly Operand[];
	readonly result: (event: Id) => Output | null;
	readonly links: (event: Id, direction: "up" | "down", offset: Index) => Page<Link>;
	readonly chapterOf: (frame: FrameId) => Chapter | null;
};

export type CompiledTrace = Inspection & {
	readonly artifact: Artifact;
	readonly sha256: Digest;
	readonly serialize: () => string;
};

export type CompiledDocument = {
	readonly trace: CompiledTrace;
	readonly documentSha256: Digest;
	readonly documentJson: string;
};
