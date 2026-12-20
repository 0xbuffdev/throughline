/** Internal semantic types for Specification 0009. The package still exposes schema 2. */
// Facts and addresses
export type Id = string;
export type Digest = string;
export type Integer = string;
export type Key = string;
export type Index = number;
export type FrameId = Id | "@initial";
export type Segment = Key | Index;
export type Path = ReadonlyArray<Segment>;
export type Address = { readonly entity: Id; readonly path: Path };
export type Span = { readonly doc: Id; readonly digest: Digest; readonly start: Index; readonly end: Index };
export type Source = {
	readonly id: Id;
	readonly text: string;
	readonly digest: Digest;
	readonly revision: Id;
};
export type Origin = {
	readonly id: Id;
	readonly kind: "authored" | "computed" | "simulated" | "observed" | "ai-proposed";
	readonly description?: string;
	readonly reference?: string;
};
export type Group = { readonly id: Id; readonly label: string; readonly parentId?: Id };
export type Port = {
	readonly id: Id;
	readonly label: string;
	readonly path: Path;
	readonly side: "in" | "out" | "both";
};
export type Entity = {
	readonly id: Id;
	readonly label: string;
	readonly origin: Id;
	readonly kind?: string;
	readonly groupId?: Id;
	readonly initiallyPresent?: boolean;
	readonly ports?: ReadonlyArray<Port>;
	readonly source?: Span;
};
export type Relation = {
	readonly id: Id;
	readonly from: Address;
	readonly to: Address;
	readonly fromPort?: Id;
	readonly toPort?: Id;
	readonly origin: Id;
	readonly label?: string;
	readonly kind?: string;
	readonly initiallyPresent?: boolean;
};
export type Identity = {
	readonly id: Id;
	readonly kind: "object" | "item" | "invocation";
	readonly scope?: Id;
	readonly origin: Id;
};
export type Term = {
	readonly id: Id;
	readonly form: "atom" | "group" | "fraction" | "power" | "subscript" | "index" | "operator" | "relation" | "set";
	readonly label: string;
	readonly children: ReadonlyArray<Id>;
	readonly source?: Span;
	readonly origin: Id;
};
export type RangeTarget = {
	readonly kind: "range";
	readonly at: Address;
	readonly start: Index;
	readonly count: Index;
};
export type CellTarget = { readonly kind: "cell"; readonly at: Address };
export type NamedTarget = {
	readonly kind: "entity" | "relation" | "group" | "identity" | "step" | "event" | "term" | "claim" | "chapter";
	readonly id: Id;
};
export type PortTarget = { readonly kind: "port"; readonly entity: Id; readonly port: Id };
export type SpanTarget = { readonly kind: "source"; readonly span: Span };
export type PinTarget = { readonly kind: "pin"; readonly event: Id; readonly pin: Id };
export type Target = RangeTarget | CellTarget | NamedTarget | PortTarget | SpanTarget | PinTarget;
export type Occurrence = { readonly target: Target; readonly frame: FrameId; readonly producer?: Id };
// Values and explicit execution
export type Exact = { readonly kind: "integer"; readonly coefficient: Integer; readonly unit?: Id };
export type Fixed = {
	readonly kind: "fixed";
	readonly coefficient: Integer;
	readonly scale: Index;
	readonly unit?: Id;
};
export type Word = {
	readonly kind: "word";
	readonly coefficient: Integer;
	readonly width: Index;
	readonly signed: boolean;
	readonly overflow: "wrap" | "checked";
};
export type Numeric = Exact | Fixed | Word;
export type Pointer = {
	readonly kind: "reference";
	readonly identity: Id;
	readonly path: Path;
	readonly port?: Id;
};
export type Field = { readonly key: Key; readonly cell: Cell };
export type RecordValue = { readonly kind: "record"; readonly fields: ReadonlyArray<Field> };
export type ListValue = { readonly kind: "list"; readonly items: ReadonlyArray<Cell> };
export type SparseValue = {
	readonly kind: "sparse";
	readonly length: Index;
	readonly entries: ReadonlyArray<SparseEntry>;
};
export type SparseEntry = { readonly index: Index; readonly cell: Cell };
export type Content = SparseValue | null | boolean | string | number | Numeric | Pointer | RecordValue | ListValue;
export type Known = { readonly status: "known"; readonly value: Content; readonly identity?: Id };
export type Missing = { readonly status: "unknown" | "uncomputed"; readonly reason?: string };
export type Cell = Known | Missing;
export type Seed = { readonly entity: Id; readonly value: Cell };
export type Input = { readonly pin: Id; readonly from: Occurrence };
export type Literal = { readonly pin: Id; readonly literal: Cell };
export type Operand = Input | Literal;
export type Output = { readonly pin: Id; readonly value: Cell };
export type Link = {
	readonly kind: "order" | "data" | "control" | "cause" | "synchronizes";
	readonly event: Id;
};
export type Write = {
	readonly type: "write";
	readonly at: Address;
	readonly value: Cell;
	readonly via?: Occurrence;
	readonly effect?: "copy" | "move" | "bind" | "rebind" | "unbind";
};
export type Topology = {
	readonly type: "topology";
	readonly target: "entity" | "relation";
	readonly targetId: Id;
	readonly present: boolean;
};
export type Message = {
	readonly type: "message";
	readonly relationId: Id;
	readonly messageId: Id;
	readonly phase: "sent" | "received" | "acknowledged" | "processed";
	readonly payload?: Cell;
};
export type Observation = { readonly type: "observation"; readonly at: Address; readonly value: Cell };
export type Read = { readonly type: "read"; readonly from: Occurrence; readonly value: Cell };
export type Checked = {
	readonly type: "check";
	readonly op: "add" | "subtract" | "multiply" | "equal" | "less";
	readonly inputs: ReadonlyArray<Operand>;
	readonly output: Output;
	readonly outcome: "ok" | "overflow" | "unknown";
};
export type Modeled = {
	readonly type: "evaluate";
	readonly operator: Id;
	readonly inputs: ReadonlyArray<Operand>;
	readonly output: Output;
	readonly outcome: "ok" | "error" | "unknown" | "truncated" | "cancelled";
};
export type Decision = {
	readonly type: "decide";
	readonly condition: Operand;
	readonly selected?: Id;
	readonly rejected: ReadonlyArray<Id>;
	readonly outcome: "taken" | "denied" | "unknown";
};
export type Call = {
	readonly type: "call";
	readonly invocation: Id;
	readonly caller?: Id;
	readonly inputs: ReadonlyArray<Operand>;
};
export type ReturnFact = {
	readonly type: "return";
	readonly invocation: Id;
	readonly output: Output;
	readonly via?: Occurrence;
};
export type Transfer = {
	readonly type: "transfer";
	readonly from: Occurrence;
	readonly to: Target;
	readonly payload: Cell;
};
export type Action = Write | Topology | Message | Observation | Read | Checked | Modeled | Decision | Call | ReturnFact | Transfer;
export type Fact = {
	readonly id: Id;
	readonly originId: Id;
	readonly action: Action;
	readonly links?: ReadonlyArray<Link>;
	readonly source?: Span;
	readonly term?: Id;
	readonly actor?: Id;
};
export type Tick = { readonly kind: "logical"; readonly tick: Index };
export type Wall = {
	readonly kind: "wall";
	readonly iso8601: string;
	readonly clock: Id;
	readonly end?: string;
};
export type Step = {
	readonly id: Id;
	readonly label: string;
	readonly events: ReadonlyArray<Fact>;
	readonly note?: string;
	readonly focusEntityIds?: ReadonlyArray<Id>;
	readonly time?: Tick | Wall;
};
export type Chapter = { readonly id: Id; readonly label: string; readonly first: Id; readonly last: Id };
export type Claim = {
	readonly id: Id;
	readonly text: string;
	readonly kind: "causal" | "assumption" | "explanation" | "assertion" | "inference";
	readonly originId: Id;
	readonly evidenceEventIds: ReadonlyArray<Id>;
	readonly review: "unreviewed" | "reviewed";
};
export type Hint = { readonly kind: "graph" | "sequence" | "state-table"; readonly priority: Index };
export type Scope = {
	readonly objective: string;
	readonly assumptions: ReadonlyArray<string>;
	readonly omissions: ReadonlyArray<string>;
};
export type Artifact = {
	readonly schemaVersion: 3;
	readonly id: Id;
	readonly title?: string;
	readonly scope: Scope;
	readonly origins: ReadonlyArray<Origin>;
	readonly sources?: ReadonlyArray<Source>;
	readonly groups?: ReadonlyArray<Group>;
	readonly identities?: ReadonlyArray<Identity>;
	readonly terms?: ReadonlyArray<Term>;
	readonly entities: ReadonlyArray<Entity>;
	readonly relations: ReadonlyArray<Relation>;
	readonly initialState: ReadonlyArray<Seed>;
	readonly steps: ReadonlyArray<Step>;
	readonly chapters?: ReadonlyArray<Chapter>;
	readonly claims?: ReadonlyArray<Claim>;
	readonly views?: ReadonlyArray<Hint>;
	readonly end: "static" | "complete" | "error" | "cancelled" | "truncated" | "open";
};

export type Issue = {
	readonly code: Id;
	readonly pointer: string;
	readonly start?: Index;
	readonly end?: Index;
	readonly target?: Target;
	readonly frame?: FrameId;
};

export type QueryCell = Cell | { readonly status: "absent" };
