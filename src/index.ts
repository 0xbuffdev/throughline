/** Pure schema-2 Throughline core. No legacy domain compiler or React imports. */
/**
 * Schema-2 semantic artifact boundary (TL-U02). The previous domain-tagged parser is not a public API.
 */
export {
	ARTIFACT_LIMITS,
	ARTIFACT_SCHEMA_VERSION,
} from "./v2/model";
export type {
	CausalEvidence,
	Cell,
	ReadonlyJsonValue,
	ReadonlyCell,
	ReadonlySemanticEvent,
	ReadonlyOrigin,
	ReadonlyRelation,
	ReadonlyClaim,
	ValidatedArtifact,
	Claim,
	CompiledFrame,
	CompiledTrace,
	HistoryEntry,
	StateSnapshot,
	StateChange,
	PresenceChange,
	TraceInspector,
	WriteChange,
	Entity,
	Entity as V2Entity,
	EventBase,
	Group,
	Id,
	JsonValue,
	Origin,
	OriginKind,
	Path,
	QueryCell,
	Relation,
	Relation as V2Relation,
	SemanticEvent,
	Step,
	ViewHint,
	VisualArtifact,
	SourceIds,
	ViewDescriptor,
	ViewItem,
	ViewKind,
	ViewRequest,
} from "./v2/model";
export {
	ArtifactValidationError,
	parseArtifactJson,
	serializeArtifact,
	validateArtifact,
} from "./v2/validator";

/** Pure schema-2 atomic replay; no legacy domain compatibility layer. */
export { compileArtifact, ArtifactCompilationError } from "./v2/compiler";

/** Pure indexed schema-2 queries with no React, network or legacy adapter. */
export { inspectTrace, TraceQueryError } from "./v2/inspector";

/** Renderer-independent, source-linked v2 graph/placeholder projection. */
export { projectView } from "./v2/views";

/** Pure renderer-independent Explain/Inspect projection; trusted v2 indexes only. */
export { projectInspection } from "./v2/inspection";
export type {
	InspectionChapter, InspectionClaim, InspectionEvidence, InspectionFocus,
	InspectionRecorded,
	InspectionRelation, InspectionRequest, InspectionSelection, InspectionStateRow,
	InspectionView,
} from "./v2/inspection";

/** Single unqualified thl authoring surface: strict JSON or reviewed prose. */
export {
	ThroughlineAuthoringError, normalizeThlBody, parseIntentBlock, parseThlBody,
	artifactRelativePath, validateSidecarManifest, resolveThlBody, artifactSha256,
} from "./v2/authoring";
export type {
	IntentBlock, ThlBody, SidecarEntry, SidecarManifest, MaterializationOptions,
	AuthoringErrorCode,
} from "./v2/authoring";
export { sha256Text } from "./v2/sha256";
