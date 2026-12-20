import { matrixLesson } from "./lessons.js";
import type { VisualArtifact } from "../v2/model.js";
import { known, step, write, type ReferenceExample } from "./model.js";

/** A 2×2 calculation with each dot product independently testable. */
const left = [[1, 2], [3, 4]];
const right = [[5, 6], [7, 8]];
const cells = [
	{ row: 0, col: 0, products: [5, 14], sum: 19, expression: "1 × 5 + 2 × 7 = 19" },
	{ row: 0, col: 1, products: [6, 16], sum: 22, expression: "1 × 6 + 2 × 8 = 22" },
	{ row: 1, col: 0, products: [15, 28], sum: 43, expression: "3 × 5 + 4 × 7 = 43" },
	{ row: 1, col: 1, products: [18, 32], sum: 50, expression: "3 × 6 + 4 × 8 = 50" },
] as const;

const artifact: VisualArtifact = {
	schemaVersion: 2,
	id: "matrixMultiplyTwo",
	title: "2×2 matrix multiplication — four explicit dot products",
	origins: [{ id: "author", kind: "authored",
		description: "Small checked arithmetic example, not a live numerical algorithm" }],
	entities: [
		{ id: "left", label: "Left matrix A" },
		{ id: "right", label: "Right matrix B" },
		{ id: "result", label: "Computed matrix C" },
		{ id: "terms", label: "Most recent dot-product operands" },
	],
	relations: [
		{ id: "readsA", from: "left", to: "result", label: "Declared left operand" },
		{ id: "readsB", from: "right", to: "result", label: "Declared right operand" },
	],
	initialState: {
		left: known(left),
		right: known(right),
		result: known([[0, 0], [0, 0]]),
		terms: known(null),
	},
	steps: cells.map(({ row, col, products, sum, expression }) =>
		step("cell" + row + col, "Calculate C[" + row + "][" + col + "]",
			"Dot product: " + expression +
			". The result cell and terms are explicit model writes, not inferred by a renderer.",
			[
				write("write" + row + col, "result", sum, [row, col]),
				write("terms" + row + col, "terms", {
					row, column: col, products: [...products], total: sum,
				}),
			], ["left", "right", "result", "terms"])),
	claims: [
		{ id: "rowColumn", kind: "explanation", originId: "author",
			text: "Each modeled C cell is the sum of pairwise products of one row of A and one column of B.",
			evidenceEventIds: ["write00", "write01", "write10", "write11"],
			review: "reviewed" },
	],
	views: [{ kind: "state-table", priority: 0 }, { kind: "graph", priority: 1 }],
};

export const matrixReference: ReferenceExample = { ...matrixLesson, artifact };
