import { artifactRelativePath, parseIntentBlock } from "../host/authoring";
import { draftManifest, editableEntries, parseManifest } from "../v3/authoring";
import { compileDocument } from "../v3/compiler";
import { SemanticError } from "../v3/issue";
import { TrustedContentRoot, TrustedFileError } from "./files";

/** Keep wire offsets relative to the original file. Only decode a second
 * time on failure, never attach file contents to a diagnostic. */
export class WireFileError extends SemanticError {
	constructor(error: SemanticError, readonly file: string, readonly point: string, readonly manifest: boolean) {
		super(error.issue);
	}
}

function coordinates(bytes: Uint8Array, offset?: number) {
	if (offset === undefined) return "";
	const source = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
	let line = 1, start = 0;
	for (let i = 0; i < offset; i++) {
		if (source[i] === "\r") {
			if (source[i + 1] === "\n" && i + 1 < offset) i++;
		} else if (source[i] !== "\n") continue;
		line++;
		start = i + 1;
	}
	return ":" + line + ":" + (offset - start + 1);
}

/** Internal schema 3 filesystem host. Root and loader are selected by the
 * caller. A manifest entry supplies only a validated relative locator. */
export class SemanticRoot extends TrustedContentRoot {
	private wire<T>(file: string, manifest: boolean, parse: (bytes: Uint8Array) => T): T {
		const bytes = this.readBytes(file);
		try {
			return parse(bytes);
		} catch (error) {
			if (!(error instanceof SemanticError)) throw error;
			throw new WireFileError(error, file, coordinates(bytes, error.issue.start), manifest);
		}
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
