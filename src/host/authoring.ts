/** Version-independent, inert Markdown text and repository path checks. */
export type IntentBlock = Readonly<{ body: string }>;

export type AuthoringErrorCode =
	| "THL_EMPTY" | "THL_INTENT_LIMIT" | "THL_LIMIT" | "THL_UNICODE" | "THL_SYNTAX"
	| "THL_UNSUPPORTED_DOCUMENT" | "THL_PATH" | "THL_MANIFEST"
	| "THL_UNRESOLVED" | "THL_UNREVIEWED" | "THL_DIGEST" | "THL_LOADER";

export class ThroughlineAuthoringError extends Error {
	constructor(public readonly code: AuthoringErrorCode, message: string) {
		super(code + ": " + message);
		this.name = "ThroughlineAuthoringError";
	}
}

export function authoringFailure(code: AuthoringErrorCode, message: string): never {
	throw new ThroughlineAuthoringError(code, message);
}

export function normalizeThlBody(body: string): string {
	if (typeof body !== "string") authoringFailure("THL_SYNTAX", "expected a string body");
	// Never let UTF-8 TextEncoder silently replace malformed Unicode before hashing.
	for (let i = 0; i < body.length; i++) {
		const code = body.charCodeAt(i);
		if (code >= 0xd800 && code <= 0xdbff) {
			const low = body.charCodeAt(++i);
			if (!(low >= 0xdc00 && low <= 0xdfff))
				authoringFailure("THL_UNICODE", "lone high surrogate in thl text");
		} else if (code >= 0xdc00 && code <= 0xdfff) {
			authoringFailure("THL_UNICODE", "lone low surrogate in thl text");
		}
	}
	return body.replace(/\r\n?/g, "\n");
}

/** Parse inert descriptive intent. It is not an executable language. */
export function parseIntentBlock(markdownBody: string): IntentBlock {
	const body = normalizeThlBody(markdownBody);
	if (body.length > 262_144)
		authoringFailure("THL_INTENT_LIMIT", "prose intent exceeds 262,144 UTF-16 units");
	if (!body.trim()) authoringFailure("THL_EMPTY", "thl body cannot be empty");
	if (body.trimStart().startsWith("{"))
		authoringFailure("THL_SYNTAX", "opening brace selects strict JSON, not prose intent");
	return Object.freeze({ body });
}

/** Normalize validated, repository-relative POSIX document/artifact paths. */
export function artifactRelativePath(path: string): string {
	if (typeof path !== "string" || !path || path.length > 4096 ||
		path.startsWith("/") || path.includes("\\") ||
		/^[A-Za-z][A-Za-z0-9+.-]*:/.test(path) || path.includes("\0"))
		authoringFailure("THL_PATH", "expected a repository-relative POSIX path");
	let decoded: string;
	try { decoded = decodeURIComponent(path); }
	catch { return authoringFailure("THL_PATH", "invalid percent escape in repository path"); }
	if (decoded.startsWith("/") || decoded.includes("\\") || decoded.includes("\0") ||
		/^[A-Za-z][A-Za-z0-9+.-]*:/.test(decoded))
		authoringFailure("THL_PATH", "unsafe decoded repository path");
	for (const segment of decoded.split("/")) {
		if (segment === "" || segment === "." || segment === ".." || /[\u0000-\u001f]/.test(segment))
			authoringFailure("THL_PATH", "empty, dot or traversal path segment");
	}
	// Reject encoded separators and ambiguous aliases, not just literal ../.
	if (decoded !== path)
		authoringFailure("THL_PATH", "percent-encoded path components are not allowed");
	return path;
}
