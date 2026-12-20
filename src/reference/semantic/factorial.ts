import type { Artifact } from "../../v3/model.js";
import { factorialLesson } from "../lessons.js";
import { known, list, record, relation, seed, step, write } from "./facts.js";

/**
 * factorial(4) is a small authored evaluation, not a JavaScript runtime
 * recording. Every push/pop is an explicit new value of the modeled stack.
 */
const stackOf = (levels: readonly number[]) =>
	list(...levels.map(n => record({
		n: known(n), call: known("factorial(" + n + ")"), waitingFor: known(n > 1 ? n - 1 : null),
	})));

export const factorialArtifact: Artifact = {
	schemaVersion: 3,
	scope: {
		objective: factorialLesson.description,
		assumptions: ["The base case is factorial(1) = 1."],
		omissions: ["Runtime stack layout and instruction timing."],
	},
	end: "complete",
	id: "factorialFour",
	title: "Recursive factorial — explicit frames and return values",
	origins: [{ id: "author", kind: "authored",
		description: "Hand-authored mathematical trace; not sampled runtime internals" }],
	groups: [{ id: "recursion", label: "Authored recursive evaluation" }],
	entities: [
		{ id: "stack", origin: "author", label: "Modeled call stack", groupId: "recursion" },
		{ id: "returned", origin: "author", label: "Last returned value", groupId: "recursion" },
		{ id: "result", origin: "author", label: "Final factorial", groupId: "recursion" },
	],
	relations: [
		relation("unwind", "stack", "returned", "Authored return-value dependency"),
		relation("finish", "returned", "result", "Final result assignment"),
	],
	initialState: [
		seed("stack", list()),
		seed("returned", known(null)),
		seed("result", known(null)),
	],
	steps: [
		step("enter4", "Enter factorial(4)", "Push the outer call; its return awaits factorial(3).",
			[write("push4", "stack", stackOf([4]))], ["stack"]),
		step("enter3", "Enter factorial(3)", "The outer frame is still waiting while factorial(3) calls factorial(2).",
			[write("push3", "stack", stackOf([4, 3]))], ["stack"]),
		step("enter2", "Enter factorial(2)", "Push factorial(2) beneath the two waiting callers.",
			[write("push2", "stack", stackOf([4, 3, 2]))], ["stack"]),
		step("enter1", "Enter factorial(1)", "The base case is reached with four explicitly modeled frames.",
			[write("push1", "stack", stackOf([4, 3, 2, 1]))], ["stack"]),
		step("base1", "Return base case 1", "factorial(1) = 1; pop its frame and return to factorial(2).",
			[write("pop1", "stack", stackOf([4, 3, 2])),
				write("return1", "returned", known(1))], ["stack", "returned"]),
		step("return2", "Return factorial(2) = 2", "2 × factorial(1) = 2 × 1 = 2; pop factorial(2).",
			[write("pop2", "stack", stackOf([4, 3])),
				write("value2", "returned", known(2))], ["stack", "returned"]),
		step("return3", "Return factorial(3) = 6", "3 × factorial(2) = 3 × 2 = 6; pop factorial(3).",
			[write("pop3", "stack", stackOf([4])),
				write("value6", "returned", known(6))], ["stack", "returned"]),
		step("return4", "Return factorial(4) = 24", "4 × factorial(3) = 4 × 6 = 24; close the outer call and store the result.",
			[write("pop4", "stack", stackOf([])),
				write("value24", "returned", known(24)),
				write("factorialResult", "result", known(24))], ["stack", "returned", "result"]),
	],
	claims: [
		{ id: "baseCase", kind: "explanation", originId: "author",
			text: "The modeled base case returns 1; it is not inferred from the call diagram.",
			evidenceEventIds: ["return1"], review: "reviewed" },
		{ id: "total", kind: "explanation", originId: "author",
			text: "factorial(4) = 4 × 3 × 2 × 1 = 24 in this authored evaluation.",
			evidenceEventIds: ["return1", "value2", "value6", "value24", "factorialResult"],
			review: "reviewed" },
	],
	views: [{ kind: "graph", priority: 0 }, { kind: "state-table", priority: 1 }],
};
