import { escapeKey, unsafe } from "./decode.js";
import { reject } from "./issue.js";
import type { Occurrence, Path, Segment, Target } from "./model.js";
import { records, targetRecords } from "./records.js";

const targets = new Map<string, string>();
for (const rule of targetRecords)
	for (const name of records[rule].kind.slice(1).split("|")) targets.set(name, rule);

function member(input: object, key: string, at: string): unknown {
	const descriptor = Object.getOwnPropertyDescriptor(input, key);
	if (!descriptor) reject("reference", at);
	if (!descriptor.enumerable || !Object.hasOwn(descriptor, "value")) reject("unsafe", at);
	return descriptor.value;
}

function index(input: unknown, at: string): number {
	if (typeof input !== "number" || !Number.isSafeInteger(input) || input < 0 || Object.is(input, -0))
		reject("reference", at);
	return input;
}

/** Read only own data members. Never traverse an iterator supplied by a caller.
 * As with builders, these are in-process inputs, not a sandbox for proxies. */
export function queryPath(input: unknown, at = "/target/at/path"): Path {
	if (!Array.isArray(input)) reject("reference", at);
	if (input.length > 32) reject("limit", at);
	if (Object.getPrototypeOf(input) !== Array.prototype || Reflect.ownKeys(input).length !== input.length + 1)
		reject("unsafe", at);
	const path: Segment[] = [];
	for (let i = 0; i < input.length; i++) {
		const pointer = at + "/" + i;
		const key = member(input, String(i), pointer);
		if (typeof key === "string") {
			if (unsafe(key) || /[\uD800-\uDFFF]/u.test(key)) reject("unsafe", pointer);
			path.push(key);
		} else path.push(index(key, pointer));
	}
	return Object.freeze(path);
}

// Copy the small subset of closed wire records reachable from a query. This
// keeps returned occurrences and diagnostic targets independent of caller edits.
function copy(rule: string, input: unknown, at: string): unknown {
	if (rule === "Path") return queryPath(input, at);
	if (rule === "Index") return index(input, at);
	if (rule === "FrameId" && input === "@initial") return input;
	if (rule === "Id" || rule === "FrameId") {
		if (typeof input !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(input)) reject("reference", at);
		if (unsafe(input)) reject("unsafe", at);
		return input;
	}
	if (rule === "Digest") {
		if (typeof input !== "string" || !/^[a-f0-9]{64}$/.test(input)) reject("reference", at);
		return input;
	}
	if (rule.startsWith("=")) {
		if (typeof input !== "string" || !rule.slice(1).split("|").includes(input)) reject("reference", at);
		return input;
	}
	if (input === null || typeof input !== "object" || Array.isArray(input)) reject("reference", at);
	const proto = Object.getPrototypeOf(input);
	if (proto !== Object.prototype && proto !== null) reject("unsafe", at);
	if (rule === "Target") {
		const kind = member(input, "kind", at + "/kind");
		const name = typeof kind === "string" && targets.get(kind);
		if (!name) reject("reference", at + "/kind");
		rule = name;
	}
	const fields = records[rule];
	const result: Record<string, unknown> = {};
	for (const key of Reflect.ownKeys(input)) {
		if (typeof key !== "string") reject("unsafe", at);
		const pointer = at + "/" + escapeKey(key);
		const field = Object.hasOwn(fields, key) && !key.endsWith("?") ? key : key + "?";
		if (!Object.hasOwn(fields, field)) reject("reference", pointer);
		const value = copy(fields[field], member(input, key, pointer), pointer);
		Object.defineProperty(result, key, { value, enumerable: true });
	}
	for (const key of Object.keys(fields))
		if (!key.endsWith("?") && !Object.hasOwn(result, key)) reject("reference", at + "/" + key);
	return Object.freeze(result);
}

export const queryTarget = (input: Target) => copy("Target", input, "/target") as Target;
export const queryOccurrence = (input: Occurrence) => copy("Occurrence", input, "") as Occurrence;
