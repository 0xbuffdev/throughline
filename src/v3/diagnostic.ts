import { SemanticError } from "./issue";
import type { Issue } from "./model";

export function category(code: string) {
	switch (code) {
		case "syntax": return "THL_ARTIFACT_SYNTAX";
		case "version": return "THL_ARTIFACT_VERSION";
		case "limit": return "THL_ARTIFACT_LIMIT";
		case "reference": return "THL_ARTIFACT_REFERENCE";
		case "conflict": return "THL_ARTIFACT_CONFLICT";
		case "hash": return "THL_DIGEST";
		case "unsupported": return "THL_UNSUPPORTED_DOCUMENT";
		case "shape": case "unsafe": case "duplicate": return "THL_ARTIFACT_SHAPE";
		default: return "THL_ARTIFACT_COMPILATION";
	}
}

export function describeIssue({ code, pointer, start, end }: Issue): string {
	const span = start === undefined ? "" : " UTF-16 [" + start + "," + end + ")";
	return code + " at " + JSON.stringify(pointer.slice(0, 1024)) + span;
}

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

export function parseWire<T>(file: string, bytes: Uint8Array, manifest: boolean, parse: (bytes: Uint8Array) => T): T {
	try {
		return parse(bytes);
	} catch (error) {
		if (!(error instanceof SemanticError)) throw error;
		throw new WireFileError(error, file, coordinates(bytes, error.issue.start), manifest);
	}
}

export function describeError(error: SemanticError) {
	const file = error instanceof WireFileError ? error.file + error.point + ": " : "";
	return file + describeIssue(error.issue);
}
