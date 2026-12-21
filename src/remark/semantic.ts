import { AuthoringError, resolveThlBody, type Host } from "../v3/authoring";
import { category, describeIssue } from "../v3/diagnostic";
import { SemanticError } from "../v3/issue";
import { FenceError, transform, type TransformOptions } from "./transform";

export type ThroughlineRemarkOptions = TransformOptions & Partial<Pick<Host, "manifest" | "loadDocument">>;

/** Internal build adapter. The host supplies reviewed bytes. The generated
 * component receives only a canonical artifact as a literal attribute. */
export function remarkSemantic(options: ThroughlineRemarkOptions = {}) {
	return transform(options, "loadDocument", () => (body, ordinal, document, budget) => {
		try {
			const host = options.manifest && options.loadDocument ? {
				get document() { return document(); },
				ordinal, manifest: options.manifest, loadDocument: options.loadDocument,
			} : undefined;
			return resolveThlBody(body, host, budget).trace.serialize();
		} catch (error) {
			if (error instanceof AuthoringError) throw new FenceError(error.code, error.message);
			if (error instanceof SemanticError) throw new FenceError(category(error.issue.code), describeIssue(error.issue));
			throw error;
		}
	});
}
