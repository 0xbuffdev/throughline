import { sha256Text } from "../../../sha256.js";
import type { Action, Artifact, Cell, Checked, Fact, Occurrence, Path, Seed, Step } from "../../../v3/model.js";
import { known } from "../facts.js";

export const integer = (n: number) => known({ kind: "integer", coefficient: String(n) });
export const pending: Cell = { status: "uncomputed", reason: "Waiting for a result" };
export const event = (id: string, action: Action): Fact => ({ id, originId: "author", action });
export const frame = (id: string, label: string, ...events: Fact[]): Step => ({ id, label, events });
export const at = (entity: string, path: Path = [], frame = "@initial", producer?: string): Occurrence => ({
	frame, target: { kind: "cell", at: { entity, path } }, ...(producer ? { producer } : {}),
});
export const output = (frame: string, id: string): Occurrence =>
	({ frame, target: { kind: "pin", event: id, pin: "result" }, producer: id });

export function check(id: string, op: Checked["op"], left: Occurrence, right: Occurrence, value: Cell) {
	return event(id, { type: "check", op, outcome: "ok",
		inputs: [{ pin: "left", from: left }, { pin: "right", from: right }],
		output: { pin: "result", value } });
}

export function model(id: string, objective: string, initialState: Seed[], steps: Step[]): Artifact {
	return {
		schemaVersion: 3, id, scope: { objective, assumptions: [], omissions: [] },
		origins: [{ id: "author", kind: "authored" }],
		entities: initialState.map(({ entity }) => ({ id: entity, origin: "author", label: entity })),
		relations: [], initialState, steps, end: "complete",
	};
}

// Offsets refer to the exact embedded text. These statements are never executed.
export function statements(lines: string[]) {
	const text = lines.join("\n");
	const digest = sha256Text(text);
	const sources = [{ id: "code", text, digest, revision: "first" }];
	const spans = lines.map((line, i) => {
		const start = lines.slice(0, i).join("\n").length + Number(i > 0);
		return { doc: "code", digest, start, end: start + line.length };
	});
	return { sources, spans };
}
