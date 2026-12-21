/** Pure schema 3 entry. No filesystem, renderer or executable content. */
import { resolveThlBody as resolve, type Host } from "./authoring";
import { compileDocument as decodeDocument } from "./compiler";
import type { CompiledDocument } from "./inspection";

export const ARTIFACT_SCHEMA_VERSION = 3;
export type * from "./model";
export type { CausalEvidence, CompiledDocument, CompiledTrace, Inspection, Page, StateSnapshot } from "./inspection";
export type { ReferenceSite } from "./state";
export type { PresenceChange, StateChange, WriteChange } from "./timeline";
export type { Entry, Host, Manifest } from "./authoring";
export { AuthoringError, parseManifest } from "./authoring";
export { compileBytes, compileTrusted } from "./compiler";
export { SemanticError } from "./issue";

/** Bare artifact or a plan-free envelope. The wrapper and artifact retain
 * separate digests even when a consumer needs only the trace. */
export function compileDocument(bytes: Uint8Array): CompiledDocument {
	return decodeDocument(bytes);
}

/** Resolve one fence. Multi-fence hosts own aggregate document budgets. */
export function resolveThlBody(body: string, host?: Host): CompiledDocument {
	return resolve(body, host);
}

export { projectInspection, type InspectionRequest, type InspectionView } from "./inspect";
export { projectView, type ViewRequest, type ViewDescriptor } from "./views";
export type { Evidence, Ref } from "./projection";
