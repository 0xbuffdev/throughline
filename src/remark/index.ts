import {
	parseThlBody, resolveParsedThlBody, validateSidecarManifest,
	type MaterializationOptions, type SidecarManifest,
} from "../v2/authoring";
import { ArtifactValidationError, serializeArtifact } from "../v2/validator";
import { FenceError, transform, type TransformOptions } from "./transform";

export type ThroughlineRemarkOptions = TransformOptions & Pick<MaterializationOptions, "manifest" | "loadArtifact">;

/** Validate every thl fence before committing literal MDX replacements. */
export function remarkThroughline(options: ThroughlineRemarkOptions = {}) {
	return transform(options, "loadArtifact", () => {
		let manifest: SidecarManifest | undefined;
		return (body, ordinal, document, budget) => {
			budget.body(body);
			try {
				const parsed = parseThlBody(body);
				const locator = parsed.kind === "intent" ? document() : undefined;
				if (locator && !manifest && options.manifest && options.loadArtifact)
					manifest = validateSidecarManifest(options.manifest);
				const artifact = resolveParsedThlBody(parsed, {
					document: locator, ordinal, manifest, loadArtifact: options.loadArtifact,
				});
				const json = serializeArtifact(artifact);
				budget.artifact(json);
				return json;
			} catch (error) {
				if (error instanceof ArtifactValidationError) throw new FenceError("THL_ARTIFACT", error.message);
				if (error instanceof Error && error.name === "ArtifactCompilationError")
					throw new FenceError("THL_COMPILATION", error.message);
				throw error;
			}
		};
	});
}
export default remarkThroughline;
