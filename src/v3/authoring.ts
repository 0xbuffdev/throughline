import { sha256Text } from "../sha256.js";
import { MAX_BYTES } from "./budget.js";
import { compileDocument } from "./compiler.js";
import { decode, escapeKey } from "./decode.js";
import { reject } from "./issue.js";
import type { Digest } from "./model.js";

export type Entry = {
	readonly document: string;
	readonly ordinal: number;
	readonly intentSha256: Digest;
	readonly documentPath: string;
	readonly documentSha256: Digest;
	readonly artifactSha256: Digest;
	readonly review: "reviewed";
};
export type Manifest = { readonly version: 2; readonly entries: readonly Entry[] };

type Category = "THL_EMPTY" | "THL_INTENT_LIMIT" | "THL_LIMIT" | "THL_UNICODE" | "THL_SYNTAX" |
	"THL_PATH" | "THL_MANIFEST" | "THL_UNRESOLVED" | "THL_UNREVIEWED" | "THL_DIGEST" | "THL_LOADER";

export class AuthoringError extends Error {
	readonly code: Category;
	readonly pointer: string;

	constructor(code: Category, pointer: string) {
		super(code + (pointer ? " at " + pointer : ""));
		this.name = "AuthoringError";
		this.code = code;
		this.pointer = pointer;
	}
}

function fail(code: Category, pointer = ""): never {
	throw new AuthoringError(code, pointer);
}

// The filesystem host still owns root confinement and symlink checks.
function relativePath(input: unknown, pointer: string): string {
	if (typeof input !== "string" || !input || input.length > 4096 || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(input) ||
		/[\\%\u0000-\u001f]/.test(input) || /[\uD800-\uDFFF]/u.test(input) ||
		input.split("/").some(part => !part || part === "." || part === "..")) fail("THL_PATH", pointer);
	return input;
}

function ordinal(value: unknown, pointer: string): number {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || Object.is(value, -0))
		fail("THL_MANIFEST", pointer);
	return value;
}

function locator(document: string, position: number) {
	return document + "\u0000" + position;
}

const indexes = new WeakMap<Manifest, ReadonlyMap<string, number>>();
const fields = ["artifactSha256", "document", "documentPath", "documentSha256", "intentSha256", "ordinal", "review"];

function closed(input: unknown, keys: readonly string[], path: string): asserts input is Record<string, unknown> {
	if (!input || typeof input !== "object" || Array.isArray(input)) reject("shape", path);
	for (const key of [...new Set([...keys, ...Object.keys(input)])].sort()) {
		if (!keys.includes(key) || !Object.hasOwn(input, key)) reject("shape", path + "/" + escapeKey(key));
	}
}

/** Only reviewed manifests can be resolved. Draft creation belongs to the
 * authoring host and cannot mark entries reviewed through this API. */
export function parseManifest(bytes: Uint8Array): Manifest {
	return decode(bytes, root => {
		if (!root || typeof root !== "object" || Array.isArray(root)) reject("shape", "");
		if (!("version" in root) || root.version !== 2) reject("version", "/version");
		closed(root, ["version", "entries"], "");
		if (!("entries" in root) || !Array.isArray(root.entries)) reject("shape", "/entries");
		if (root.entries.length > 10_000) reject("limit", "/entries");
		const positions = new Map<string, number>();
		let duplicate: string | undefined;
		const entries = root.entries.map((input: unknown, i): Entry => {
			const path = "/entries/" + i;
			closed(input, fields, path);
			const digest = (key: string) => {
				const value = input[key];
				if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) reject("shape", path + "/" + key);
				return value;
			};
			const artifactSha256 = digest("artifactSha256");
			const document = relativePath(input.document, path + "/document");
			const documentPath = relativePath(input.documentPath, path + "/documentPath");
			const documentSha256 = digest("documentSha256");
			const intentSha256 = digest("intentSha256");
			const position = ordinal(input.ordinal, path + "/ordinal");
			if (input.review === "unreviewed") fail("THL_UNREVIEWED", path + "/review");
			if (input.review !== "reviewed") reject("shape", path + "/review");
			const key = locator(document, position);
			if (positions.has(key)) duplicate ??= path + "/ordinal";
			positions.set(key, i);
			return Object.freeze({ document, ordinal: position, intentSha256, documentPath,
				documentSha256, artifactSha256, review: "reviewed" as const });
		});
		if (duplicate) reject("duplicate", duplicate);
		const manifest = Object.freeze({ version: 2 as const, entries: Object.freeze(entries) });
		indexes.set(manifest, positions);
		return manifest;
	});
}

export type Host = {
	readonly document: string;
	readonly ordinal: number;
	readonly manifest: Manifest;
	readonly loadDocument: (relativePath: string) => Uint8Array;
};

/** One inert fence body from a trusted Markdown host. A brace commits to
 * strict JSON, so even malformed JSON never reaches a sidecar loader. */
export function resolveThlBody(body: string, host?: Host) {
	if (typeof body !== "string") fail("THL_SYNTAX");
	if (body.length > MAX_BYTES) fail("THL_LIMIT");
	if (/[\uD800-\uDFFF]/u.test(body)) fail("THL_UNICODE");
	const start = body.trimStart();
	if (!start) fail("THL_EMPTY");
	if (start.startsWith("{")) return compileDocument(new TextEncoder().encode(body));
	const intent = body.replace(/\r\n?/g, "\n");
	if (intent.length > 262_144) fail("THL_INTENT_LIMIT");
	if (!host) fail("THL_UNRESOLVED");
	const manifest = host.manifest;
	const index = indexes.get(manifest);
	if (!index) fail("THL_MANIFEST");
	const key = locator(relativePath(host.document, "/document"), ordinal(host.ordinal, "/ordinal"));
	const position = index.get(key);
	if (position === undefined) fail("THL_UNRESOLVED");
	const entry = manifest.entries[position];
	const path = "/entries/" + position;
	if (entry.intentSha256 !== sha256Text(intent)) fail("THL_DIGEST", path + "/intentSha256");
	let bytes: Uint8Array;
	try {
		bytes = host.loadDocument(entry.documentPath);
	} catch {
		fail("THL_LOADER");
	}
	const resolved = compileDocument(bytes, true);
	if (resolved.trace.sha256 !== entry.artifactSha256) fail("THL_DIGEST", path + "/artifactSha256");
	if (resolved.documentSha256 !== entry.documentSha256) fail("THL_DIGEST", path + "/documentSha256");
	return resolved;
}
