import type { Artifact, Chapter, Step } from "../../../v3/model.js";
import { list, seed } from "../facts.js";
import { at, check, event, frame, integer, model, output, pending } from "./facts.js";

export function productsTrace(a: number[][], b: number[][]): Artifact {
	const inner = b.length, cols = b[0]?.length;
	if (!a.length || !inner || !cols || Math.max(a.length, inner, cols) > 8 ||
		a.some(row => row.length !== inner) || b.some(row => row.length !== cols) ||
		[...a, ...b].some(row => row.some(n => !Number.isSafeInteger(n) || Math.abs(n) > 1_000_000)))
		throw new RangeError("Expected compatible rectangular matrices up to 8×8 with integer entries up to ±1,000,000");
	const matrix = (rows: number[][]) => list(...rows.map(row => list(...row.map(integer))));
	const steps: Step[] = [], chapters: Chapter[] = [];
	for (let i = 0; i < a.length; i++) {
		for (let j = 0; j < cols; j++) {
			const id = String(i) + j;
			const label = "C[" + i + "][" + j + "]";
			let accumulator = at("zero"), total = 0;
			for (let k = 0; k < inner; k++) {
				const key = id + k;
				const product = a[i][k] * b[k][j];
				total += product;
				steps.push(frame("pair" + key, label + " product " + k,
					check("multiply" + key, "multiply", at("a", [i, k]), at("b", [k, j]), integer(product))));
				steps.push(frame("sum" + key, label + " partial sum " + k,
					check("add" + key, "add", accumulator, output("pair" + key, "multiply" + key), integer(total))));
				accumulator = output("sum" + key, "add" + key);
			}
			steps.push(frame("store" + id, "Store " + label, event("write" + id, {
				type: "write", at: { entity: "c", path: [i, j] }, via: accumulator, value: integer(total),
			})));
			chapters.push({ id: "cell" + id, label, first: "pair" + id + "0", last: "store" + id });
		}
	}
	return { ...model("dotProducts", "Trace every product into its destination cell.", [
		seed("a", matrix(a)), seed("b", matrix(b)), seed("zero", integer(0)),
		seed("c", list(...a.map(() => list(...b[0].map(() => pending))))),
	], steps), chapters };
}
