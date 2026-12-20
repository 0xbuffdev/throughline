import { compileTrusted } from "../../v3/compiler.js";
import type { Artifact } from "../../v3/model.js";
import { binaryLesson, checkoutLesson, factorialLesson, matrixLesson, type Lesson } from "../lessons.js";
import { binaryArtifact } from "./binary.js";
import { checkoutArtifact } from "./checkout.js";
import { factorialArtifact } from "./factorial.js";
import { matrixArtifact } from "./matrix.js";

export type ReferenceExample = Lesson & { readonly artifact: Artifact };

/** Validate once at catalog construction. Keep the canonical string private
 * so each editor gets a detached working copy of the same authored facts. */
function reference(lesson: Lesson, artifact: Artifact): ReferenceExample {
	const trace = compileTrusted(artifact);
	const canonical = trace.serialize();
	const seen = new Set<string>();
	const questions = lesson.questions.map(question => {
		const evidence = question.evidenceEventIds;
		if (seen.has(question.id) || !evidence.length || new Set(evidence).size !== evidence.length)
			throw new Error("Invalid question evidence in " + lesson.id + "/" + question.id);
		seen.add(question.id);
		for (const id of evidence) trace.eventById(id);
		return Object.freeze({ ...question, evidenceEventIds: Object.freeze([...evidence]) });
	});
	return Object.freeze({
		...lesson,
		questions: Object.freeze(questions),
		caveats: Object.freeze([...lesson.caveats]),
		get artifact(): Artifact {
			return JSON.parse(canonical) as Artifact;
		},
	});
}

export const EXAMPLES: readonly ReferenceExample[] = Object.freeze([
	reference(factorialLesson, factorialArtifact),
	reference(matrixLesson, matrixArtifact),
	reference(binaryLesson, binaryArtifact),
	reference(checkoutLesson, checkoutArtifact),
]);
