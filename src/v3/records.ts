// Closed artifact records from Specification 0009. A trailing ? marks an optional field.
// Rule names refer to records or scalar checks. = lists permitted literal values.
export const records: Readonly<Record<string, Readonly<Record<string, string>>>> = {
	Address: {"entity": "Id", "path": "Path"},
	Span: {"doc": "Id", "digest": "Digest", "start": "Index", "end": "Index"},
	Source: {"id": "Id", "text": "string", "digest": "Digest", "revision": "Id"},
	Origin: {
		"id": "Id",
		"kind": "=authored|computed|simulated|observed|ai-proposed",
		"description?": "string",
		"reference?": "string"
	},
	Group: {"id": "Id", "label": "string", "parentId?": "Id"},
	Port: {"id": "Id", "label": "string", "path": "Path", "side": "=in|out|both"},
	Entity: {
		"id": "Id",
		"label": "string",
		"origin": "Id",
		"kind?": "string",
		"groupId?": "Id",
		"initiallyPresent?": "boolean",
		"ports?": "Port[]",
		"source?": "Span"
	},
	Relation: {
		"id": "Id",
		"from": "Address",
		"to": "Address",
		"fromPort?": "Id",
		"toPort?": "Id",
		"origin": "Id",
		"label?": "string",
		"kind?": "string",
		"initiallyPresent?": "boolean"
	},
	Identity: {"id": "Id", "kind": "=object|item|invocation", "scope?": "Id", "origin": "Id"},
	Term: {
		"id": "Id",
		"form": "=atom|group|fraction|power|subscript|index|operator|relation|set",
		"label": "string",
		"children": "Id[]",
		"source?": "Span",
		"origin": "Id"
	},
	RangeTarget: {"kind": "=range", "at": "Address", "start": "Index", "count": "Index"},
	CellTarget: {"kind": "=cell", "at": "Address"},
	NamedTarget: {"kind": "=entity|relation|group|identity|step|event|term|claim|chapter", "id": "Id"},
	PortTarget: {"kind": "=port", "entity": "Id", "port": "Id"},
	SpanTarget: {"kind": "=source", "span": "Span"},
	PinTarget: {"kind": "=pin", "event": "Id", "pin": "Id"},
	Occurrence: {"target": "Target", "frame": "FrameId", "producer?": "Id"},
	Exact: {"kind": "=integer", "coefficient": "Integer", "unit?": "Id"},
	Fixed: {"kind": "=fixed", "coefficient": "Integer", "scale": "Index", "unit?": "Id"},
	Word: {
		"kind": "=word",
		"coefficient": "Integer",
		"width": "Index",
		"signed": "boolean",
		"overflow": "=wrap|checked"
	},
	Pointer: {"kind": "=reference", "identity": "Id", "path": "Path", "port?": "Id"},
	Field: {"key": "Key", "cell": "Cell"},
	RecordValue: {"kind": "=record", "fields": "Field[]"},
	ListValue: {"kind": "=list", "items": "Cell[]"},
	SparseValue: {"kind": "=sparse", "length": "Index", "entries": "SparseEntry[]"},
	SparseEntry: {"index": "Index", "cell": "Cell"},
	Known: {"status": "=known", "value": "Content", "identity?": "Id"},
	Missing: {"status": "=unknown|uncomputed", "reason?": "string"},
	Seed: {"entity": "Id", "value": "Cell"},
	Input: {"pin": "Id", "from": "Occurrence"},
	Literal: {"pin": "Id", "literal": "Cell"},
	Output: {"pin": "Id", "value": "Cell"},
	Link: {"kind": "=order|data|control|cause|synchronizes", "event": "Id"},
	Write: {
		"type": "=write",
		"at": "Address",
		"value": "Cell",
		"via?": "Occurrence",
		"effect?": "=copy|move|bind|rebind|unbind"
	},
	Topology: {"type": "=topology", "target": "=entity|relation", "targetId": "Id", "present": "boolean"},
	Message: {
		"type": "=message",
		"relationId": "Id",
		"messageId": "Id",
		"phase": "=sent|received|acknowledged|processed",
		"payload?": "Cell"
	},
	Observation: {"type": "=observation", "at": "Address", "value": "Cell"},
	Read: {"type": "=read", "from": "Occurrence", "value": "Cell"},
	Checked: {
		"type": "=check",
		"op": "=add|subtract|multiply|equal|less",
		"inputs": "Operand[]",
		"output": "Output",
		"outcome": "=ok|overflow|unknown"
	},
	Modeled: {
		"type": "=evaluate",
		"operator": "Id",
		"inputs": "Operand[]",
		"output": "Output",
		"outcome": "=ok|error|unknown|truncated|cancelled"
	},
	Decision: {
		"type": "=decide",
		"condition": "Operand",
		"selected?": "Id",
		"rejected": "Id[]",
		"outcome": "=taken|denied|unknown"
	},
	Call: {"type": "=call", "invocation": "Id", "caller?": "Id", "inputs": "Operand[]"},
	ReturnFact: {"type": "=return", "invocation": "Id", "output": "Output", "via?": "Occurrence"},
	Transfer: {"type": "=transfer", "from": "Occurrence", "to": "Target", "payload": "Cell"},
	Fact: {
		"id": "Id",
		"originId": "Id",
		"action": "Action",
		"links?": "Link[]",
		"source?": "Span",
		"term?": "Id",
		"actor?": "Id"
	},
	Tick: {"kind": "=logical", "tick": "Index"},
	Wall: {"kind": "=wall", "iso8601": "string", "clock": "Id", "end?": "string"},
	Step: {
		"id": "Id",
		"label": "string",
		"events": "Fact[]",
		"note?": "string",
		"focusEntityIds?": "Id[]",
		"time?": "Time"
	},
	Chapter: {"id": "Id", "label": "string", "first": "Id", "last": "Id"},
	Claim: {
		"id": "Id",
		"text": "string",
		"kind": "=causal|assumption|explanation|assertion|inference",
		"originId": "Id",
		"evidenceEventIds": "Id[]",
		"review": "=unreviewed|reviewed"
	},
	Hint: {"kind": "=graph|sequence|state-table", "priority": "Index"},
	Scope: {"objective": "string", "assumptions": "string[]", "omissions": "string[]"},
	Artifact: {
		"schemaVersion": "=3",
		"id": "Id",
		"title?": "string",
		"scope": "Scope",
		"origins": "Origin[]",
		"sources?": "Source[]",
		"groups?": "Group[]",
		"identities?": "Identity[]",
		"terms?": "Term[]",
		"entities": "Entity[]",
		"relations": "Relation[]",
		"initialState": "Seed[]",
		"steps": "Step[]",
		"chapters?": "Chapter[]",
		"claims?": "Claim[]",
		"views?": "Hint[]",
		"end": "=static|complete|error|cancelled|truncated|open"
	},
};

// Both byte validation and read-side target validation use this closed union.
export const targetRecords = [
	"RangeTarget", "CellTarget", "NamedTarget", "PortTarget", "SpanTarget", "PinTarget",
];
