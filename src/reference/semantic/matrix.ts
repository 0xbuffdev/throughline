import type { Artifact } from "../../v3/model.js";
import { matrixLesson } from "../lessons.js";
import { known, list, record, relation, seed, step, write } from "./facts.js";

/** A 2×2 calculation with each dot product independently testable. */
const matrix = (rows: number[][]) => list(...rows.map(row => list(...row.map(known))));
const left = [[1, 2], [3, 4]];
const right = [[5, 6], [7, 8]];
const cells = [
	{ row: 0, col: 0, products: [5, 14], sum: 19, expression: "1 × 5 + 2 × 7 = 19" },
	{ row: 0, col: 1, products: [6, 16], sum: 22, expression: "1 × 6 + 2 × 8 = 22" },
	{ row: 1, col: 0, products: [15, 28], sum: 43, expression: "3 × 5 + 4 × 7 = 43" },
	{ row: 1, col: 1, products: [18, 32], sum: 50, expression: "3 × 6 + 4 × 8 = 50" },
] as const;

export const matrixArtifact: Artifact = {
	schemaVersion: 3,
	scope: {
		objective: matrixLesson.description,
		assumptions: ["Every result cell starts at zero."],
		omissions: ["Memory layout, rounding and parallel scheduling."],
	},
	end: "complete",
	id: "matrixMultiplyTwo",
	title: "2×2 matrix multiplication — four explicit dot products",
	origins: [{ id: "author", kind: "authored",
		description: "Small checked arithmetic example, not a live numerical algorithm" }],
	entities: [
		{ id: "left", origin: "author", label: "Left matrix A" },
		{ id: "right", origin: "author", label: "Right matrix B" },
		{ id: "result", origin: "author", label: "Computed matrix C" },
		{ id: "terms", origin: "author", label: "Most recent dot-product operands" },
	],
	relations: [
		relation("readsA", "left", "result", "Declared left operand"),
		relation("readsB", "right", "result", "Declared right operand"),
	],
	initialState: [
		seed("left", matrix(left)),
		seed("right", matrix(right)),
		seed("result", matrix([[0, 0], [0, 0]])),
		seed("terms", known(null)),
	],
	steps: cells.map(({ row, col, products, sum, expression }) =>
		step("cell" + row + col, "Calculate C[" + row + "][" + col + "]",
			"Dot product: " + expression +
			". The result cell and terms are explicit model writes, not inferred by a renderer.",
			[
				write("write" + row + col, "result", known(sum), [row, col]),
				write("terms" + row + col, "terms", record({
					row: known(row), column: known(col), products: list(...products.map(known)), total: known(sum),
				})),
			], ["left", "right", "result", "terms"])),
	claims: [
		{ id: "rowColumn", kind: "explanation", originId: "author",
			text: "Each modeled C cell is the sum of pairwise products of one row of A and one column of B.",
			evidenceEventIds: ["write00", "write01", "write10", "write11"],
			review: "reviewed" },
	],
	views: [{ kind: "state-table", priority: 0 }, { kind: "graph", priority: 1 }],
};
