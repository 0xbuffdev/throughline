import { SemanticError, reject } from "./issue.js";
import { encodeJson } from "../canonical-json.js";

const MAX_BYTES = 4 * 1024 * 1024;
export const unsafe = (key: string) =>
	key === "constructor" || key === "prototype" || key === "__proto__";
export const escapeKey = (key: string) => key.replaceAll("~", "~0").replaceAll("/", "~1");

/** SC-01 needs original number lexemes, decoded key uniqueness and UTF-16 spans.
 * Only byte input crosses this boundary. No getters, revivers or builder callbacks.
 */
export function decode<T>(bytes: Uint8Array, consume: (root: unknown, canonical: string) => T): T {
	if (!(bytes instanceof Uint8Array)) reject("unsafe", "");
	if (bytes.byteLength > MAX_BYTES) reject("limit", "");
	let text: string;
	try {
		// Keep a BOM in the input so it fails the JSON grammar.
		text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
	} catch {
		reject("syntax", "");
	}
	let cursor = 0;
	let remaining = 1_000_000;
	const spans = new Map<string, [number, number]>();
	const number = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
	const ws = /[ \t\r\n]*/y;
	function space() {
		ws.lastIndex = cursor;
		ws.exec(text);
		cursor = ws.lastIndex;
	}
	function failure(pointer: string, start = cursor, code = "syntax"): never {
		throw new SemanticError({ code, pointer, start, end: Math.min(text.length, Math.max(cursor, start + 1)) });
	}

	function string(pointer: string): string {
		const start = cursor;
		if (text[cursor] !== '"') failure(pointer);
		cursor++;
		while (cursor < text.length) {
			const c = text[cursor++];
			if (c === '"') {
				let decoded: string;
				try { decoded = JSON.parse(text.slice(start, cursor)); }
				catch { failure(pointer, start); }
				if (/[\uD800-\uDFFF]/u.test(decoded)) failure(pointer, start, "unsafe");
				return decoded;
			}
			if (c === "\\" && cursor < text.length) cursor++;
		}
		return failure(pointer, start);
	}

	function scalar(pointer: string): unknown {
		if (text[cursor] === '"') return string(pointer);
		for (const [token, value] of [["true", true], ["false", false], ["null", null]] as const) {
			if (text.startsWith(token, cursor)) {
				cursor += token.length;
				return value;
			}
		}
		const start = cursor;
		number.lastIndex = start;
		const match = number.exec(text);
		if (!match) failure(pointer);
		cursor = number.lastIndex;
		const n = Number(match[0]);
		if (!Number.isFinite(n) || Object.is(n, -0) || (Number.isInteger(n) && !Number.isSafeInteger(n)) ||
			(n === 0 && /[1-9]/.test(match[0].split(/[eE]/, 1)[0]))) failure(pointer, start, "unsafe");
		return n;
	}

	function read(pointer: string, depth: number): unknown {
		space();
		const start = cursor;
		if (depth > 32 || --remaining < 0) failure(pointer, start, "limit");
		const token = text[cursor];
		let result: unknown;
		if (token === "{" || token === "[") {
			cursor++;
			const array = token === "[";
			const close = array ? "]" : "}";
			const out = array ? [] as unknown[] : Object.create(null) as Record<string, unknown>;
			space();
			if (text[cursor] !== close) {
				for (let i = 0; ; i++) {
					space();
					if (--remaining < 0) failure(pointer, cursor, "limit");
					const keyStart = cursor;
					const key = array ? String(i) : string(pointer);
					const path = pointer + "/" + escapeKey(key);
					if (!array) {
						if (Object.hasOwn(out, key)) failure(path, keyStart);
						if (unsafe(key)) failure(path, keyStart, "unsafe");
						space();
						if (text[cursor] !== ":") failure(path);
						cursor++;
					}
					Object.defineProperty(out, key, { value: read(path, depth + 1), enumerable: true });
					space();
					if (text[cursor] === close) break;
					if (text[cursor] !== ",") failure(pointer);
					cursor++;
				}
			}
			cursor++;
			result = Object.freeze(out);
		} else result = scalar(pointer);
		// Valid artifact member names are fixed and short. Avoid retaining many
		// expanded copies of a large invalid ancestor key for diagnostics.
		if (pointer.length <= 1024) spans.set(pointer, [start, cursor]);
		return result;
	}

	const root = read("", 1);
	space();
	if (cursor !== text.length) failure("");
	const canonical = encodeJson(root);
	if (new TextEncoder().encode(canonical).byteLength > MAX_BYTES) reject("limit", "");
	try {
		return consume(root, canonical);
	} catch (err) {
		if (!(err instanceof SemanticError)) throw err;
		let pointer = err.issue.pointer;
		while (pointer && !spans.has(pointer)) pointer = pointer.slice(0, pointer.lastIndexOf("/"));
		const span = spans.get(pointer);
		if (!span) throw err;
		throw new SemanticError({ ...err.issue, start: span[0], end: span[1] });
	}
}
