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
