import { artifactRelativePath, parseIntentBlock } from "../host/authoring";
import { draftManifest, editableEntries, parseManifest } from "../v3/authoring";
import { compileDocument } from "../v3/compiler";
import { parseWire } from "../v3/diagnostic";
import { TrustedContentRoot, TrustedFileError } from "./files";

export { WireFileError } from "../v3/diagnostic";

/** Internal schema 3 filesystem host. Root and loader are selected by the
 * caller. A manifest entry supplies only a validated relative locator. */
export class SemanticRoot extends TrustedContentRoot {
	private wire<T>(file: string, manifest: boolean, parse: (bytes: Uint8Array) => T): T {
		return parseWire(file, this.readBytes(file), manifest, parse);
	}

	validate(file: string) {
		return this.wire(file, false, bytes => compileDocument(bytes));
	}

	reviewedHost(file: string) {
		const manifest = this.wire(file, true, parseManifest);
		return Object.freeze({
			manifest,
			documentForFile: (path: string) => this.relativeForFile(path),
			loadDocument: (path: string) => this.readBytes(path),
		});
	}

	materialize(document: string, ordinal: number, body: string, documentPath: string, manifestPath: string) {
		artifactRelativePath(document);
		artifactRelativePath(documentPath);
		artifactRelativePath(manifestPath);
		if (manifestPath === document || manifestPath === documentPath || document === documentPath)
			throw new TrustedFileError("THL_PATH", "source, envelope and manifest must have distinct paths");
		// An inline or malformed JSON fence cannot trigger any sidecar reads.
		const intent = parseIntentBlock(body);
		const compiled = this.wire(documentPath, false, bytes => compileDocument(bytes, true));
		const prior = this.exists(manifestPath) ? this.wire(manifestPath, true, editableEntries) : [];
		const next = draftManifest(prior, document, ordinal, intent, documentPath, compiled);
		this.writeManifest(manifestPath, next);
	}
}
