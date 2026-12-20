import { reject } from "./issue.js";

export const MAX_BYTES = 4 * 1024 * 1024;
export const MAX_DEPTH = 32;
export const MAX_INPUT_UNITS = 1_000_000;
const MAX_COMPILED_UNITS = 8_000_000;
export type Charge = (count: number, path: string) => void;

/** Size includes the value itself and one unit per member or array slot.
 * Only immutable compiler-owned values reach this cache. Sharing can save
 * counting work, but a second expansion costs the same as the first. */
export function compilationBudget() {
	let remaining = MAX_COMPILED_UNITS;
	const sizes = new WeakMap<object, number>();

	function charge(count: number, path: string) {
		if (!Number.isSafeInteger(count) || count < 0 || count > remaining) reject("limit", path);
		remaining -= count;
	}

	function size(value: unknown, path: string): number {
		if (value === null || typeof value !== "object") return 1;
		const cached = sizes.get(value);
		if (cached !== undefined) return cached;
		let units = 1;
		if (Array.isArray(value)) {
			for (const item of value) {
				units += 1 + size(item, path);
				if (units > remaining) reject("limit", path);
			}
		} else {
			for (const key of Object.keys(value)) {
				units += 1 + size((value as Record<string, unknown>)[key], path);
				if (units > remaining) reject("limit", path);
			}
		}
		sizes.set(value, units);
		return units;
	}

	function expand(value: unknown, path: string) {
		charge(size(value, path), path);
	}
	return { charge, expand };
}

export type CompilationBudget = ReturnType<typeof compilationBudget>;
