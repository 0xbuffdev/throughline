import type {
	Cell, JsonValue, Path, SemanticEvent, Step, VisualArtifact,
} from "../v2/model.js";

import type { Lesson } from "./lessons.js";
export type { ReferenceQuestion } from "./lessons.js";

export type ReferenceExample = Lesson & { readonly artifact: VisualArtifact };

export const known = (value: JsonValue): Cell => ({ status: "known", value });

/** Explicit writes only: source state changes cannot be invented by a view. */
export function write(
	id: string, entityId: string, value: JsonValue,
	path: Path = [], originId = "author",
): SemanticEvent {
	return { id, originId, type: "write", entityId, path, value: known(value) };
}

export function step(
	id: string, label: string, note: string, events: SemanticEvent[],
	focusEntityIds: string[] = [],
): Step {
	return {
		id, label, note, events,
		...(focusEntityIds.length ? { focusEntityIds } : {}),
	};
}
