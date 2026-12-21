import {
	ARTIFACT_SCHEMA_VERSION, compileBytes, compileDocument, compileTrusted, parseManifest, projectInspection, projectView, resolveThlBody,
	type Artifact, type CompiledDocument, type CompiledTrace, type Inspection, type Occurrence,
	type InspectionView, type Page, type QueryCell, type Ref, type StateChange, type ViewDescriptor,
} from "@0xbuff/throughline";
import { EXAMPLES } from "@0xbuff/throughline/examples";
import { createNodeThroughlineHost } from "@0xbuff/throughline/node";
import remarkThroughline from "@0xbuff/throughline/remark";

const artifact: Artifact = EXAMPLES[0].artifact;
const version: 3 = ARTIFACT_SCHEMA_VERSION;
const trace: CompiledTrace = compileTrusted(artifact);
const encoded = new TextEncoder().encode(trace.serialize());
const inspection: Inspection = compileBytes(encoded);
const frame = inspection.frameIdAt(0);
const target = { kind: "cell", at: { entity: "result", path: [] } } as const;
const value: QueryCell = inspection.valueOf({ frame, target });
const occurrences: Page<Occurrence> = inspection.occurrences(target, 0);
const changes: readonly StateChange[] = inspection.diff(0, inspection.frameCount - 1);
const detail: InspectionView = projectInspection(trace, { frameIndex: 0, target });
const view: ViewDescriptor = projectView(trace, { frameIndex: 0 });
if (view.kind === "graph") {
	const ref: Ref = view.nodes[0].ref;
	// @ts-expect-error Native projections retain the artifact binding.
	ref.artifactSha256 = "other";
}
if (detail.selected?.current.status === "pending") {
	// @ts-expect-error A pending result cannot expose future evidence.
	detail.selected.current.value;
}
const document: CompiledDocument = compileDocument(encoded);
const host = createNodeThroughlineHost({ root: ".", manifestPath: "review.json" });
remarkThroughline({ ...host, mode: "mdx" });
resolveThlBody("Explain", { ...host, document: "intro.md", ordinal: 0 });

// @ts-expect-error Only schema 3 is assignable.
const legacy: Artifact = { ...artifact, schemaVersion: 2 };
// @ts-expect-error Decode original bytes, never an already-parsed object.
compileBytes(artifact);
// @ts-expect-error The reviewed manifest is immutable.
parseManifest(encoded).entries.pop();
// @ts-expect-error Trace metadata is immutable.
trace.artifact.scope.objective = "edited";
// @ts-expect-error The inspection API is read-only.
inspection.stateAt = () => null;
// @ts-expect-error Query pages cannot be edited.
occurrences.items.push({ frame, target });
// @ts-expect-error Absence cannot be written into a seed.
const seed: Artifact["initialState"][number] = { entity: "x", value: { status: "absent" } };
// @ts-expect-error The read-only host has no approval mechanism.
host.approve();
