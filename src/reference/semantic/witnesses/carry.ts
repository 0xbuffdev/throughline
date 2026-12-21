import type { Artifact, Cell, Occurrence, Step } from "../../../v3/model.js";
import { known, list, seed } from "../facts.js";
import { at, event, frame, model, output, pending } from "./facts.js";

type Bit = 0 | 1 | null;
const bit = (n: Bit): Cell => n === null ? { status: "unknown", reason: "Unspecified signal" } : known(n);

// The producer supplies Boolean gate outcomes. The engine records the pins
// and checks all captures. The truth-table test is the independent oracle.
export function carryTrace(a: Bit[], b: Bit[], initial: Bit): Artifact {
	if (!a.length || a.length !== b.length || a.length > 16) throw new RangeError("Expected 1–16 equal-width bits");
	const steps: Step[] = [];
	let carry = initial;
	let input = at("carry");
	for (let i = 0; i < a.length; i++) {
		const left = at("a", [i]), right = at("b", [i]);
		const gate = (name: string, operator: string, x: Occurrence, y: Occurrence, result: Bit) =>
			event(name + i, { type: "evaluate", operator, outcome: result === null ? "unknown" : "ok",
				inputs: [{ pin: "a", from: x }, { pin: "b", from: y }], output: { pin: "result", value: bit(result) } });
		const x = a[i], y = b[i];
		const xor = (u: Bit, v: Bit): Bit => u === null || v === null ? null : u === v ? 0 : 1;
		const and = (u: Bit, v: Bit): Bit => u === 0 || v === 0 ? 0 : u === null || v === null ? null : 1;
		const partial = xor(x, y), generated = and(x, y);
		const sum = xor(partial, carry), propagated = and(partial, carry);
		carry = generated === 1 || propagated === 1 ? 1 :
			generated === null || propagated === null ? null : 0;
		steps.push(frame("pair" + i, "Column " + i + " input gates",
			gate("xor", "xor", left, right, partial), gate("and", "and", left, right, generated)));
		const pair = output("pair" + i, "xor" + i);
		steps.push(frame("combine" + i, "Combine with incoming carry",
			gate("sumBit", "xor", pair, input, sum), gate("propagate", "and", pair, input, propagated)));
		steps.push(frame("merge" + i, "Merge carry paths", gate("carryOut", "or",
			output("pair" + i, "and" + i), output("combine" + i, "propagate" + i), carry)));
		steps.push(frame("store" + i, "Store the sum and outgoing carry",
			event("digit" + i, { type: "write", at: { entity: "sum", path: [i] }, value: bit(sum),
				via: output("combine" + i, "sumBit" + i) }),
			event("carryWrite" + i, { type: "write", at: { entity: "carry", path: [] }, value: bit(carry),
				via: output("merge" + i, "carryOut" + i) })));
		input = at("carry", [], "store" + i, "carryWrite" + i);
	}
	const trace = model("carryFlow", "Follow each column from input gates to stored sum and carry.", [
		seed("a", list(...a.map(bit))), seed("b", list(...b.map(bit))),
		seed("carry", bit(initial)), seed("sum", list(...a.map(() => pending))),
	], steps);
	return { ...trace, scope: { ...trace.scope, assumptions: ["Index zero is the least significant bit.",
		"The final carry indicates unsigned overflow."], omissions: ["Physical gate timing."] } };
}
