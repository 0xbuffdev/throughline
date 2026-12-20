import type { Artifact } from "../../v3/model.js";
import { binaryLesson } from "../lessons.js";
import { known, list, relation, seed, step, write } from "./facts.js";

/**
 * Four-bit unsigned ripple-carry addition. The leading fifth bit is explicit.
 * This is one checked example, not a general-purpose binary interpreter.
 */
const left = [1, 0, 1, 1]; // 11
const right = [0, 1, 1, 0]; // 6
const operations = [
	{ bit: 0, index: 3, a: 1, b: 0, inCarry: 0, outBit: 1, outCarry: 0 },
	{ bit: 1, index: 2, a: 1, b: 1, inCarry: 0, outBit: 0, outCarry: 1 },
	{ bit: 2, index: 1, a: 0, b: 1, inCarry: 1, outBit: 0, outCarry: 1 },
	{ bit: 3, index: 0, a: 1, b: 0, inCarry: 1, outBit: 0, outCarry: 1 },
] as const;

export const binaryArtifact: Artifact = {
	schemaVersion: 3,
	scope: {
		objective: binaryLesson.description,
		assumptions: ["Both inputs are unsigned four-bit values. The result has room for a fifth bit."],
		omissions: ["Signed arithmetic, hardware timing and gate delays."],
	},
	end: "complete",
	id: "binaryAddition",
	title: "4-bit unsigned addition — 1011 + 0110",
	origins: [{ id: "author", kind: "authored",
		description: "Authored arithmetic with independently checked carry truth" }],
	entities: [
		{ id: "left", origin: "author", label: "Operand A (MSB-first)" },
		{ id: "right", origin: "author", label: "Operand B (MSB-first)" },
		{ id: "sum", origin: "author", label: "Five-bit sum (MSB-first)" },
		{ id: "carry", origin: "author", label: "Current carry-out" },
		{ id: "decimal", origin: "author", label: "Final unsigned sum" },
	],
	relations: [
		relation("operandA", "left", "sum", "Declared addend A"),
		relation("operandB", "right", "sum", "Declared addend B"),
	],
	initialState: [
		seed("left", list(...left.map(known))),
		seed("right", list(...right.map(known))),
		seed("sum", list(known(0), known(0), known(0), known(0), known(0))),
		seed("carry", known(0)),
		seed("decimal", known(null)),
	],
	steps: [
		...operations.map(({ bit, index, a, b, inCarry, outBit, outCarry }) =>
			step("bit" + bit, "Add bit " + bit + " (from right)",
				a + " + " + b + " + carry " + inCarry + " = " +
				(outBit + 2 * outCarry) + "; output " + outBit +
				", carry " + outCarry + ".",
				[
					write("sumBit" + bit, "sum", known(outBit), [index + 1]),
					write("carryBit" + bit, "carry", known(outCarry)),
				], ["left", "right", "sum", "carry"])),
		step("finalCarry", "Commit the leading carry and decimal result",
			"The highest carry-out is 1. The explicit result is 10001₂ = 17₁₀.",
			[
				write("leadingCarry", "sum", known(1), [0]),
				write("decimalSum", "decimal", known(17)),
			], ["sum", "decimal"]),
	],
	claims: [
		{ id: "unsignedSum", kind: "explanation", originId: "author",
			text: "For the declared 4-bit unsigned operands, 1011₂ + 0110₂ = 10001₂ = 17.",
			evidenceEventIds: ["sumBit0", "sumBit1", "sumBit2", "sumBit3",
				"leadingCarry", "decimalSum"], review: "reviewed" },
	],
	views: [{ kind: "state-table", priority: 0 }, { kind: "graph", priority: 1 }],
};
