import type { Artifact, Cell } from "../../../v3/model.js";
import { known, seed, write } from "../facts.js";
import { at, event, frame, model, statements } from "./facts.js";

export function bindingsTrace(): Artifact {
	const { sources, spans } = statements([
		"const fixed = original", "let current = fixed", "const copy = { ...original }",
		"current.count = 2", "current = copy", "fixed = copy", "end inner scope", "end outer scope",
	]);
	const owner = (identity: string): Cell => ({ status: "known", identity,
		value: { kind: "record", fields: [{ key: "count", cell: known(1) }] } });
	const ref = (identity: string) => known({ kind: "reference", identity, path: [] });
	const empty = known(null);
	const trace = model("bindingLifetime", "Trace direct references, independent copies and scope exits.", [
		seed("original", owner("a")), seed("copy", empty), seed("fixed", empty), seed("current", empty),
	], [
		frame("bind", "Create a constant binding", event("fixedRef", { type: "write", effect: "bind",
			at: { entity: "fixed", path: [] }, value: ref("a") })),
		frame("alias", "Bind the mutable slot to the same object", event("aliasRef", { type: "write",
			effect: "bind", at: { entity: "current", path: [] }, value: ref("a"), via: at("fixed", [], "bind", "fixedRef") })),
		frame("duplicate", "Copy the value into a distinct owner", event("copyValue", { type: "write", effect: "copy",
			at: { entity: "copy", path: [] }, value: owner("b"), via: at("original", [], "alias") })),
		frame("mutate", "Write the shared field", { ...write("increment", "original", known(2), ["count"]),
			links: [{ kind: "data", event: "aliasRef" }] }),
		frame("redirect", "Rebind the mutable slot", { ...event("redirectRef", { type: "write", effect: "rebind",
			at: { entity: "current", path: [] }, value: ref("b") }), links: [{ kind: "data", event: "copyValue" }] }),
		frame("deny", "Deny reassignment of the constant", event("denied", { type: "decide",
			condition: { pin: "mutable", literal: known(false) }, outcome: "denied", rejected: ["assign"] })),
		frame("leaveInner", "Remove the mutable alias and copy", event("releaseCurrent", { type: "write",
			effect: "unbind", at: { entity: "current", path: [] }, value: empty }), write("retireB", "copy", empty)),
		frame("leaveOuter", "Remove the remaining binding and owner", event("releaseFixed", { type: "write",
			effect: "unbind", at: { entity: "fixed", path: [] }, value: empty }), write("retireA", "original", empty)),
	]);
	return { ...trace, sources, identities: ["a", "b"].map(id => ({ id, origin: "author", kind: "object" })),
		steps: trace.steps.map((step, i) => ({ ...step, events: step.events.map(e => ({ ...e, source: spans[i] })) })),
		scope: { ...trace.scope, omissions: ["Allocation, garbage collection and physical addresses."] } };
}
