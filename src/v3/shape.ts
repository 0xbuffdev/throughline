import { escapeKey, unsafe } from "./decode.js";
import { records } from "./records.js";
import { reject } from "./issue.js";
import type { Artifact, Numeric, SparseValue, RecordValue } from "./model.js";
import { coefficient } from "./numeric.js";

const limits = new Map(Object.entries({
	"/entities": 200, "/relations": 1000, "/groups": 200, "/steps": 2000, "/claims": 1000,
	"/sources": 200, "/terms": 10000, "/identities": 10000, "/chapters": 2000,
}));

// Resolve each union exactly once by its discriminant, including recursive Cell.
const variants = new Map<string, Map<string, string>>();
function variantsOf(rule: string, key: string, choices: string[]) {
	const table = new Map<string, string>();
	for (const choice of choices)
		for (const tag of records[choice][key].slice(1).split("|")) table.set(tag, choice);
	variants.set(rule, table);
}
variantsOf("Action", "type", ["Write", "Topology", "Message", "Observation", "Read", "Checked",
	"Modeled", "Decision", "Call", "ReturnFact", "Transfer"]);
variantsOf("Target", "kind", ["RangeTarget", "CellTarget", "NamedTarget", "PortTarget", "SpanTarget", "PinTarget"]);
variantsOf("Content", "kind", ["Exact", "Fixed", "Word", "Pointer", "RecordValue", "ListValue", "SparseValue"]);
variantsOf("Time", "kind", ["Tick", "Wall"]);
variantsOf("Cell", "status", ["Known", "Missing"]);

function checkContainer(rule: string, input: unknown, path: string) {
	if (rule === "SparseValue") {
		const { entries, length } = input as SparseValue;
		if (length > 1_000_000) reject("limit", path + "/length");
		let prev = -1;
		for (const [i, entry] of entries.entries()) {
			if (entry.index <= prev || entry.index >= length) reject("shape", path + "/entries/" + i + "/index");
			prev = entry.index;
		}
	}
	if (rule === "RecordValue") {
		const seen = new Set<string>();
		for (const [i, { key }] of (input as RecordValue).fields.entries()) {
			if (seen.has(key)) reject("duplicate", path + "/fields/" + i + "/key");
			seen.add(key);
		}
	}
	if (rule === "Exact" || rule === "Fixed" || rule === "Word") coefficient(input as Numeric, path);
}

type RecordData = Record<string, unknown>;
const object = (v: unknown): v is RecordData => typeof v === "object" && v !== null && !Array.isArray(v);

/** Shape checking only. An Artifact must also pass declaration checks and replay. */
export function artifactShape(input: unknown): Artifact {
	if (!object(input)) reject("shape", "");
	if (input.schemaVersion !== 3) reject("version", "/schemaVersion");
	let events = 0, spans = 0, sourceLength = 0;
	const references: [string, string][] = [];
	function visit(rule: string, value: unknown, path: string): void {
		if (rule === "Content" && (value === null || ["boolean", "number", "string"].includes(typeof value))) return;
		if (rule === "FrameId" && value === "@initial") return;
		if (rule === "FrameId") rule = "Id";
		if (rule === "Segment") rule = typeof value === "string" ? "Key" : "Index";
		if (rule === "Path" || rule.endsWith("[]")) {
			if (!Array.isArray(value)) reject("shape", path);
			const max = rule === "Path" ? 32 : rule === "Port[]" ? 64 : limits.get(path);
			if (max !== undefined && value.length > max) reject("limit", path);
			if (rule === "Fact[]" && (events += value.length) > 10000) reject("limit", path);
			const child = rule === "Path" ? "Segment" : rule.slice(0, -2);
			value.forEach((item, i) => visit(child, item, path + "/" + i));
			return;
		}
		if (rule === "boolean") {
			if (typeof value !== "boolean") reject("shape", path);
			return;
		}
		if (rule === "Index") {
			if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) reject("shape", path);
			return;
		}
		if (rule === "=3") return; // checked before shape dispatch
		if (rule.startsWith("=")) {
			if (typeof value !== "string" || !rule.slice(1).split("|").includes(value)) reject("shape", path);
			return;
		}
		if (["string", "Key", "Id", "Digest", "Integer"].includes(rule)) {
			if (typeof value !== "string") reject("shape", path);
			if ((rule === "Id" || rule === "Key") && unsafe(value)) reject("unsafe", path);
			if (rule === "Id" && !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value)) reject("shape", path);
			if (rule === "Digest" && !/^[a-f0-9]{64}$/.test(value)) reject("shape", path);
			if (rule === "string" && !/^\/sources\/\d+\/text$/.test(path) && !value.trim()) reject("shape", path);
			return;
		}
		if (!object(value)) reject("shape", path);
		if (rule === "Operand") rule = Object.hasOwn(value, "literal") ? "Literal" : "Input";
		const union = variants.get(rule);
		if (union) {
			const key = rule === "Action" ? "type" : rule === "Cell" ? "status" : "kind";
			const tag = value[key];
			const choice = typeof tag === "string" && union.get(tag);
			if (!choice) reject("shape", path + "/" + key);
			rule = choice;
		}
		const fields = records[rule];
		for (const key of Object.keys(value).sort()) {
			const optional = key + "?";
			const child = Object.hasOwn(fields, key) && !key.endsWith("?") ? fields[key] :
				Object.hasOwn(fields, optional) ? fields[optional] : undefined;
			const at = path + "/" + escapeKey(key);
			if (!child) reject("shape", at);
			visit(child, value[key], at);
		}
		for (const key of Object.keys(fields).sort())
			if (!key.endsWith("?") && !Object.hasOwn(value, key)) reject("shape", path + "/" + key);
		if (rule === "Span" && ++spans > 10000) reject("limit", path);
		if (rule === "Source" && (sourceLength += (value.text as string).length) > 262144) reject("limit", path);
		if (rule === "RangeTarget" && value.count === 0) reject("reference", path + "/count");
		if ((rule === "Known" || rule === "Pointer") && typeof value.identity === "string")
			references.push([value.identity, path + "/identity"]);
		checkContainer(rule, value, path);
	}
	visit("Artifact", input, "");
	const artifact = input as unknown as Artifact;
	// Dormant cells and event-only evidence still require declared IDs.
	// Liveness and uniqueness are checked separately at each commit.
	const ids = new Set(artifact.identities?.map(identity => identity.id));
	for (const [id, path] of references) if (!ids.has(id)) reject("reference", path);
	return artifact;
}
