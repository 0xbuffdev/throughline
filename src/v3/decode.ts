import { SemanticError, reject } from "./issue";
import { encodeJson } from "../canonical-json";
import { MAX_BYTES, MAX_DEPTH, MAX_INPUT_UNITS } from "./budget";

// Use intrinsic typed-array accessors. A shadow byteLength field must never
// defeat the input limit, and a proxy must fail before its traps can run.
const typedArray = Object.getPrototypeOf(Uint8Array.prototype);
const byteLength = Object.getOwnPropertyDescriptor(typedArray, "byteLength")!.get!;
const tag = Object.getOwnPropertyDescriptor(typedArray, Symbol.toStringTag)!.get!;
export const unsafe = (key: string) =>
	key === "constructor" || key === "prototype" || key === "__proto__";
export const escapeKey = (key: string) => key.replaceAll("~", "~0").replaceAll("/", "~1");

export function wireByteLength(bytes: Uint8Array): number {
	if (!ArrayBuffer.isView(bytes) || tag.call(bytes) !== "Uint8Array") reject("unsafe", "");
	return byteLength.call(bytes);
}

/** SC-01 needs original number lexemes, decoded key uniqueness and UTF-16 spans.
 * Only byte input crosses this boundary. No getters, revivers or builder callbacks.
 */
export function decode<T>(
	bytes: Uint8Array, consume: (root: unknown, canonical: string) => T, mode: "artifact" | "document" = "artifact",
): T {
	if (wireByteLength(bytes) > MAX_BYTES) reject("limit", "");
	let text: string;
	try {
		// Keep a BOM in the input so it fails the JSON grammar.
		text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
	} catch {
		reject("syntax", "");
	}
	let cursor = 0;
	// The existing authoring host caps a whole file at 4 MiB. Count the
	// embedded artifact independently so wrapping cannot enlarge its budget.
	let remaining = MAX_INPUT_UNITS;
	const envelopeAllowance = 1_300_000 - MAX_INPUT_UNITS;
	let canonicalBytes = 0;
	const encoder = new TextEncoder();
	// Most keys and IDs need no escaping and have one byte per code unit.
	const plain = /^[\x20-\x21\x23-\x5b\x5d-\x7e]*$/;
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

	function spend(count: number, pointer: string, start: number) {
		if ((canonicalBytes += count) > MAX_BYTES) failure(pointer, start, "limit");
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
				const size = plain.test(decoded) ? decoded.length + 2 : encoder.encode(JSON.stringify(decoded)).length;
				spend(size, pointer, start);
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
				spend(token.length, pointer, cursor);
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
		spend(JSON.stringify(n).length, pointer, start);
		return n;
	}

	function read(pointer: string, depth: number): unknown {
		space();
		const start = cursor;
		if (depth > MAX_DEPTH || --remaining < 0) failure(pointer, start, "limit");
		const token = text[cursor];
		let result: unknown;
		if (token === "{" || token === "[") {
			cursor++;
			spend(2, pointer, start);
			const array = token === "[";
			const close = array ? "]" : "}";
			const out = array ? [] as unknown[] : Object.create(null) as Record<string, unknown>;
			space();
			if (text[cursor] !== close) {
				for (let i = 0; ; i++) {
					space();
					if (--remaining < 0) failure(pointer, cursor, "limit");
					spend(Number(i > 0) + Number(!array), pointer, cursor);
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
					let child: unknown;
					if (mode === "document" && path === "/artifact") {
						// Only a top-level artifact can claim the wrapper allowance.
						// Reserve any surplus until the child has finished parsing.
						remaining += envelopeAllowance;
						const reserved = Math.max(0, remaining - MAX_INPUT_UNITS);
						remaining -= reserved;
						child = read(path, 1);
						remaining += reserved;
					} else child = read(path, depth + 1);
					Object.defineProperty(out, key, { value: child, enumerable: true });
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
	if (mode === "document" && remaining < envelopeAllowance && root && typeof root === "object" &&
		Object.hasOwn(root, "artifact") && !Object.hasOwn(root, "documentVersion")) failure("", 0, "limit");
	const canonical = encodeJson(root);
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
