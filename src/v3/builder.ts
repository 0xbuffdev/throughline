import { encodeJson } from "../canonical-json.js";
import { MAX_BYTES, MAX_DEPTH, MAX_INPUT_UNITS } from "./budget.js";
import { escapeKey, unsafe } from "./decode.js";
import { reject } from "./issue.js";

/** For trusted, in-process builders only. Descriptor inspection can itself run
 * proxy traps. Untrusted callers must use the byte entry point. Never invoke
 * a getter, iterator or toJSON method supplied by a builder. */
export function builderBytes(input: unknown): Uint8Array {
	let remaining = MAX_INPUT_UNITS;
	let bytes = MAX_BYTES;
	const active = new Set<object>();
	const encoder = new TextEncoder();

	function spend(count: number, path: string) {
		if (count > bytes) reject("limit", path);
		bytes -= count;
	}
	function string(text: string, path: string) {
		if (text.length + 2 > bytes) reject("limit", path);
		if (/[\uD800-\uDFFF]/u.test(text)) reject("unsafe", path);
		spend(encoder.encode(JSON.stringify(text)).length, path);
	}
	function visit(value: unknown, path: string, depth: number): unknown {
		if (depth > MAX_DEPTH || --remaining < 0) reject("limit", path);
		if (typeof value === "string") {
			string(value, path);
			return value;
		}
		if (value === null || typeof value === "boolean" || typeof value === "number") {
			if (typeof value === "number" && (!Number.isFinite(value) || Object.is(value, -0) ||
				(Number.isInteger(value) && !Number.isSafeInteger(value)))) reject("unsafe", path);
			spend(JSON.stringify(value).length, path);
			return value;
		}
		if (typeof value !== "object" || active.has(value)) reject("unsafe", path);
		const array = Array.isArray(value);
		const proto = Object.getPrototypeOf(value);
		if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null)
			reject("unsafe", path);
		if (array && value.length > Math.floor(remaining / 2)) reject("limit", path);
		active.add(value);
		const copy = array ? [] : Object.create(null);
		const keys = Reflect.ownKeys(value);
		if (array && keys.length !== value.length + 1) reject("unsafe", path);
		if (!array && keys.length > Math.floor(remaining / 2)) reject("limit", path);
		spend(2, path);
		let count = 0;
		for (const key of keys) {
			if (typeof key !== "string") reject("unsafe", path);
			if (array && key === "length") continue;
			if (array && key !== String(count)) reject("unsafe", path);
			if (!array && key.length > bytes) reject("limit", path);
			const member = path + "/" + escapeKey(key);
			const descriptor = Object.getOwnPropertyDescriptor(value, key);
			if (!descriptor?.enumerable || !Object.hasOwn(descriptor, "value") || unsafe(key)) reject("unsafe", member);
			if (--remaining < 0) reject("limit", member);
			if (count++) spend(1, member);
			if (!array) {
				string(key, member);
				spend(1, member);
			}
			const child = visit(descriptor.value, member, depth + 1);
			Object.defineProperty(copy, key, { value: child, enumerable: true });
		}
		active.delete(value);
		return copy;
	}

	return encoder.encode(encodeJson(visit(input, "", 1)));
}
