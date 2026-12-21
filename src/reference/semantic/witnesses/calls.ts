import type { Artifact, Identity, Step } from "../../../v3/model.js";
import { known, list, seed, write } from "../facts.js";
import { at, check, event, frame, integer, model, output, pending, statements } from "./facts.js";

export function callsTrace(n: number): Artifact {
	if (!Number.isInteger(n) || n < 0 || n > 8) throw new RangeError("Expected a factorial input from 0 through 8");
	const { sources, spans } = statements([
		"factorial(n)", "if n < 2", "return 1", "child = factorial(n - 1)", "return n * child",
	]);
	const steps: Step[] = [], identities: Identity[] = [];
	const stack = (k: number) => at("stack", [n - k, "argument"], "enter" + k, "push" + k);
	const base = Math.min(1, n);
	for (let k = n; k >= base; k--) {
		const id = "inv" + k;
		const caller = "inv" + (k + 1);
		identities.push({ id, kind: "invocation", origin: "author", ...(k === n ? {} : { scope: caller }) });
		const argument = k === n ? at("input") : output("descend" + (k + 1), "decrement" + (k + 1));
		steps.push(frame("enter" + k, "Enter factorial(" + k + ")",
			{ ...event("call" + k, { type: "call", invocation: id, ...(k === n ? {} : { caller }),
				inputs: [{ pin: "argument", from: argument }] }), source: spans[0] },
			write("push" + k, "stack", { status: "known", identity: id, value: { kind: "record",
				fields: [{ key: "argument", cell: integer(k) }] } }, [n - k])));
		steps.push(frame("test" + k, "Check the base case", {
			...check("less" + k, "less", stack(k), at("two"), known(k < 2)), source: spans[1],
		}));
		steps.push(frame("branch" + k, "Choose the return path", { ...event("decide" + k, {
			type: "decide", condition: { pin: "condition", from: output("test" + k, "less" + k) },
			...(k < 2 ? { outcome: "taken", selected: "base", rejected: ["recurse"] } as const
				: { outcome: "denied", rejected: ["base"] } as const),
		}), source: spans[1] }));
		if (k > 1) steps.push(frame("descend" + k, "Prepare the child argument", {
			...check("decrement" + k, "subtract", stack(k), at("one"), integer(k - 1)), source: spans[3],
		}));
	}
	let result = 1;
	for (let k = base; k <= n; k++) {
		result *= Math.max(1, k);
		if (k > 1) steps.push(frame("resume" + k, "Resume factorial(" + k + ")", {
			...check("product" + k, "multiply", stack(k), output("exit" + (k - 1), "return" + (k - 1)), integer(result)),
			source: spans[4],
		}));
		steps.push(frame("exit" + k, "Return " + result,
			{ ...event("return" + k, { type: "return", invocation: "inv" + k,
				output: { pin: "result", value: integer(result) },
				via: k < 2 ? at("one") : output("resume" + k, "product" + k) }), source: spans[k < 2 ? 2 : 4] },
			write("pop" + k, "stack", known(null), [n - k])));
	}
	steps.push(frame("finish", "Store the final result", event("store", { type: "write",
		at: { entity: "result", path: [] }, value: integer(result), via: output("exit" + n, "return" + n) })));
	return { ...model("factorialCalls", "Inspect calls, base cases and resumed products.", [
		seed("input", integer(n)), seed("one", integer(1)), seed("two", integer(2)),
		seed("stack", list(...identities.map(() => known(null)))), seed("result", pending),
	], steps), identities, sources };
}
