import type { Issue, Occurrence } from "./model.js";

/** SC-01 diagnostics for checks on structurally validated data. */
export class SemanticError extends Error {
	readonly issue: Issue;

	constructor(issue: Issue) {
		super(issue.code + " at " + issue.pointer);
		this.name = "SemanticError";
		this.issue = Object.freeze(issue);
	}
}

export function reject(
	code: "reference" | "occurrence" | "numeric" | "duplicate" | "shape" | "unsafe" | "limit" | "version" | "syntax" | "group" | "cycle" | "order" | "conflict" | "identity" | "hash" | "unsupported",
	pointer: string,
	at?: Occurrence,
): never {
	throw new SemanticError(at ? { code, pointer, frame: at.frame, target: at.target } : { code, pointer });
}
