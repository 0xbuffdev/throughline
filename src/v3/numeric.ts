import type { Cell, Checked, Numeric, Occurrence, Word } from "./model.js";
import { reject } from "./issue.js";

const COEFFICIENT = /^(?:0|-?[1-9][0-9]{0,77})$/;

// Call only after the closed-record check. Bound the input before any BigInt operation.
export function coefficient(value: Numeric, pointer: string): bigint {
	if (value.coefficient.length > 79 || !COEFFICIENT.test(value.coefficient))
		reject("numeric", pointer + "/coefficient");
	const n = BigInt(value.coefficient);
	if (value.kind === "fixed" && (!Number.isInteger(value.scale) || value.scale < 0 || value.scale > 18))
		reject("numeric", pointer + "/scale");
	if (value.kind === "word") {
		if (!Number.isInteger(value.width) || value.width < 1 || value.width > 256)
			reject("numeric", pointer + "/width");
		if (fit(value, n) !== n) reject("numeric", pointer + "/coefficient");
	}
	return n;
}

function fit(word: Word, n: bigint): bigint {
	return word.signed ? BigInt.asIntN(word.width, n) : BigInt.asUintN(word.width, n);
}

function sameDomain(a: Numeric, b: Numeric): boolean {
	switch (a.kind) {
		case "integer": return b.kind === "integer" && a.unit === b.unit;
		case "fixed": return b.kind === "fixed" && a.scale === b.scale && a.unit === b.unit;
		case "word": return b.kind === "word" && a.width === b.width &&
			a.signed === b.signed && a.overflow === b.overflow;
	}
}

function numeric(cell: Cell, pointer: string): Numeric | undefined {
	if (cell.status === "unknown") return undefined;
	if (cell.status !== "known") reject("numeric", pointer);
	const value = cell.value;
	if (value === null || typeof value !== "object" ||
		(value.kind !== "integer" && value.kind !== "fixed" && value.kind !== "word"))
		reject("numeric", pointer);
	return value;
}

function calculate(
	op: Checked["op"], domain: Numeric, left: bigint, right: bigint, pointer: string,
): Numeric | boolean | "overflow" {
	if (op === "equal") return left === right;
	if (op === "less") return left < right;
	if (op === "multiply" && domain.kind !== "word") {
		if (domain.unit !== undefined) reject("numeric", pointer + "/inputs");
		if (domain.kind === "fixed") {
			if (domain.scale > 9) reject("numeric", pointer + "/inputs");
			domain = { ...domain, scale: domain.scale * 2 };
		}
	}
	let result = op === "add" ? left + right : op === "subtract" ? left - right : left * right;
	if (domain.kind === "word") {
		const fitted = fit(domain, result);
		if (domain.overflow === "checked" && fitted !== result) return "overflow";
		result = fitted;
	}
	const digits = result.toString();
	if (!COEFFICIENT.test(digits)) return "overflow";
	return { ...domain, coefficient: digits };
}

/** Verify a supplied SC-04 claim. Never turn a calculated result into a write. */
export function verifyCheck(
	check: Checked,
	capture: (at: Occurrence, pointer: string) => Cell,
	pointer: string,
): void {
	if (check.inputs.length !== 2) reject("shape", pointer + "/inputs");
	const [a, b] = check.inputs;
	if (a.pin === b.pin) reject("duplicate", pointer + "/inputs/1/pin");
	if (check.output.pin === a.pin || check.output.pin === b.pin)
		reject("duplicate", pointer + "/output/pin");

	const [left, right] = check.inputs.map((input, i) => {
		const path = pointer + "/inputs/" + i;
		const source = "literal" in input ? path + "/literal" : path + "/from";
		const cell = "literal" in input ? input.literal : capture(input.from, source);
		const domain = numeric(cell, source);
		if (!domain) return undefined;
		return { domain, n: coefficient(domain, source + "/value") };
	});
	if (left && right && !sameDomain(left.domain, right.domain))
		reject("numeric", pointer + "/inputs/1");
	const expected = left && right
		? calculate(check.op, left.domain, left.n, right.n, pointer)
		: "unknown";
	const outcome = typeof expected === "string" ? expected : "ok";
	if (check.outcome !== outcome) reject("numeric", pointer + "/outcome");

	const output = check.output.value;
	const path = pointer + "/output/value";
	if (typeof expected === "string") {
		if (output.status !== (expected === "unknown" ? "unknown" : "uncomputed"))
			reject("numeric", path);
		return;
	}
	if (output.status !== "known" || output.identity !== undefined) reject("numeric", path);
	if (typeof expected === "boolean") {
		if (output.value !== expected) reject("numeric", path);
		return;
	}
	const actual = numeric(output, path);
	if (!actual || !sameDomain(expected, actual) || expected.coefficient !== actual.coefficient)
		reject("numeric", path);
}
