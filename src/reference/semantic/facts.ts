import type { Cell, Content, Fact, Path, Relation, Seed, Step } from "../../v3/model.js";

// Trusted fixture constructors. Each call supplies one explicit semantic fact.
export const known = (value: Content): Cell => ({ status: "known", value });
export const list = (...items: Cell[]): Cell => known({ kind: "list", items });
export const record = (fields: Readonly<Record<string, Cell>>): Cell =>
	known({ kind: "record", fields: Object.entries(fields).map(([key, cell]) => ({ key, cell })) });
export const seed = (entity: string, value: Cell): Seed => ({ entity, value });

export function relation(id: string, from: string, to: string, label: string): Relation {
	return { id, origin: "author", from: { entity: from, path: [] }, to: { entity: to, path: [] }, label };
}

export function write(id: string, entity: string, value: Cell, path: Path = [], originId = "author"): Fact {
	return { id, originId, action: { type: "write", at: { entity, path }, value } };
}

export function step(id: string, label: string, note: string, events: Fact[], focusEntityIds: string[]): Step {
	return { id, label, note, events, focusEntityIds };
}
