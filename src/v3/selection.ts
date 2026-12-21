import type { Charge } from "./budget";
import { encodeJson } from "../canonical-json";
import { reject } from "./issue";
import { coefficient } from "./numeric";
import type {
	Address, Cell, Content, FrameId, Id, Occurrence, Path, QueryCell, RangeTarget, RecordValue,
	Read, SparseEntry, Write,
} from "./model";

// Views of compiler-owned, immutable indexes. Inactive declarations have no live cell.
// Only writes from this commit belong in writes, including unchanged writes.
export type Snapshot = {
	readonly index: number;
	readonly cells: ReadonlyMap<Id, Cell | undefined>;
	readonly writes: ReadonlyMap<Id, Write>;
};
export type Snapshots = ReadonlyMap<FrameId, Snapshot>;

const ABSENT = Object.freeze({ status: "absent" as const });

function lowerBound(entries: readonly SparseEntry[], index: number, pointer: string, charge?: Charge): number {
	let lo = 0;
	let hi = entries.length;
	while (lo < hi) {
		charge?.(2, pointer); // array slot and stored index
		const mid = Math.floor((lo + hi) / 2);
		if (entries[mid].index < index) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

const fieldIndex = new WeakMap<RecordValue, ReadonlyMap<string, number>>();

/** Index positions, never cell values. Replacing children cannot reorder
 * their record, so later snapshots can safely reuse this index. */
export function indexFields(value: RecordValue, pointer: string, charge?: Charge): ReadonlyMap<string, number> {
	const existing = fieldIndex.get(value);
	if (existing) return existing;
	charge?.(3 * value.fields.length, pointer); // slot, key and index entry
	const fields = new Map<string, number>();
	value.fields.forEach((entry, i) => fields.set(entry.key, i));
	if (Object.isFrozen(value)) fieldIndex.set(value, fields);
	return fields;
}

/** Only for a rebuild of the same record with identical keys and positions. */
export function withUpdatedFields(previous: RecordValue, fields: RecordValue["fields"]): RecordValue {
	const value = Object.freeze({ ...previous, fields });
	const positions = fieldIndex.get(previous);
	if (positions) fieldIndex.set(value, positions);
	return value;
}

function child(cell: Cell, path: Path, pointer: string, charge?: Charge, writing = false): QueryCell {
	for (const key of path) {
		charge?.(3, pointer); // segment, status and content
		if (cell.status !== "known") return writing ? ABSENT : cell;
		const value: Content = cell.value;
		if (value === null || typeof value !== "object") return ABSENT;
		if (value.kind === "record" && typeof key === "string") {
			charge?.(3, pointer); // position, field and child
			const field = indexFields(value, pointer, charge).get(key);
			if (field === undefined) return ABSENT;
			cell = value.fields[field].cell;
		} else if (value.kind === "list" && typeof key === "number") {
			charge?.(1, pointer);
			if (key >= value.items.length) return ABSENT;
			cell = value.items[key];
		} else if (value.kind === "sparse" && typeof key === "number") {
			charge?.(3, pointer);
			const entry = value.entries[lowerBound(value.entries, key, pointer, charge)];
			if (!entry || entry.index !== key) return ABSENT;
			cell = entry.cell;
		} else {
			// This includes pointers. Following a reference takes an explicit selection.
			return ABSENT;
		}
	}
	return cell;
}

/** Check the pre-step storage, including inactive entities. A missing
 * ancestor blocks a write even when a read would propagate its status. */
export function requireWritePath(root: Cell, path: Path, pointer: string, charge: Charge) {
	const cell = child(root, path, pointer, charge, true);
	if (cell.status === "absent") reject("reference", pointer);
	return cell;
}

function rangeFits(base: QueryCell, target: RangeTarget): boolean {
	if (base.status !== "known") return base.status !== "absent";
	const value = base.value;
	if (!value || typeof value !== "object") return false;
	const length = value.kind === "word" ? value.width : value.kind === "list" ? value.items.length :
		value.kind === "sparse" ? value.length : 0;
	return target.start < length && target.count <= length - target.start;
}

function rangeValue(base: QueryCell, target: RangeTarget, pointer: string, charge?: Charge): QueryCell {
	if (base.status !== "known") return base;
	if (!rangeFits(base, target)) return ABSENT;
	const value = base.value;
	if (value === null || typeof value !== "object") return ABSENT;
	const { start, count } = target;
	switch (value.kind) {
		case "word": {
			const pattern = BigInt.asUintN(value.width, coefficient(value, pointer));
			const selected = BigInt.asUintN(count, pattern >> BigInt(start));
			if (count === 1) return Object.freeze({ status: "known", value: selected === 1n });
			return Object.freeze({ status: "known", value: Object.freeze({
				kind: "word", width: count, signed: false, overflow: value.overflow,
				coefficient: selected.toString(),
			}) });
		}
		case "list": {
			charge?.(count, pointer);
			const items = Object.freeze(value.items.slice(start, start + count));
			return Object.freeze({ status: "known", value: Object.freeze({ kind: "list", items }) });
		}
		case "sparse": {
			const entries: SparseEntry[] = [];
			for (let i = lowerBound(value.entries, start, pointer, charge); i < value.entries.length; i++) {
				const { index, cell } = value.entries[i];
				if (index - start >= count) break;
				charge?.(3, pointer);
				entries.push(Object.freeze({ index: index - start, cell }));
			}
			return Object.freeze({ status: "known", value: Object.freeze({
				kind: "sparse", length: count, entries: Object.freeze(entries),
			}) });
		}
		default: return ABSENT;
	}
}

function covers(write: Write, at: Address, range?: RangeTarget): boolean {
	const path = write.at.path;
	if (write.at.entity !== at.entity) return false;
	if (path.length <= at.path.length)
		return path.every((key, i) => key === at.path[i]);
	// A single element write can supply a whole one-slot list slice.
	return range?.count === 1 && path.length === at.path.length + 1 &&
		path[at.path.length] === range.start && at.path.every((key, i) => key === path[i]);
}

function baseAt(frames: Snapshots, at: Occurrence, pointer: string, charge?: Charge) {
	const { target } = at;
	if (target.kind !== "range" && target.kind !== "cell")
		reject("reference", pointer + "/target", at);
	const frame = frames.get(at.frame);
	if (!frame) reject("reference", pointer + "/frame", at);
	const { entity, path } = target.at;
	if (!frame.cells.has(entity)) reject("reference", pointer + "/target/at/entity", at);
	if (!Array.isArray(path)) reject("reference", pointer + "/target/at/path", at);
	if (path.length > 32) reject("limit", pointer + "/target/at/path", at);
	for (const [i, key] of path.entries()) {
		if (typeof key === "string"
			? key === "__proto__" || key === "constructor" || key === "prototype"
			: !Number.isSafeInteger(key) || key < 0)
			reject(typeof key === "string" ? "unsafe" : "reference", pointer + "/target/at/path/" + i, at);
	}
	const range = target.kind === "range" ? target : undefined;
	if (range) {
		if (!Number.isSafeInteger(range.start) || range.start < 0)
			reject("reference", pointer + "/target/start", at);
		if (!Number.isSafeInteger(range.count) || range.count < 1)
			reject("reference", pointer + "/target/count", at);
	}
	const root = frame.cells.get(entity);
	const base = root ? child(root, path, pointer, charge) : ABSENT;
	return { target, frame, range, base };
}

/** A history lookup only needs presence. Never copy a whole range for one page. */
export function selectionPresent(frames: Snapshots, at: Occurrence): boolean {
	const { range, base } = baseAt(frames, at, "");
	return range ? rangeFits(base, range) : base.status !== "absent";
}

/** SC-02/05 cell and range branch. A missing position is queryable, never an operand. */
export function selectionAt(frames: Snapshots, at: Occurrence, pointer = "", charge?: Charge): QueryCell {
	const { producer } = at;
	const { target, frame, range, base } = baseAt(frames, at, pointer, charge);
	const result = range ? rangeValue(base, range, pointer, charge) : base;
	if (producer !== undefined) {
		const write = frame.writes.get(producer);
		if (frame.index === 0 || !write || result.status === "absent" || !covers(write, target.at, range))
			reject("occurrence", pointer + "/producer", at);
	}
	return result;
}

/** Operation operands may name older boundaries. A read must use the preceding one. */
export function captureSelection(
	frames: Snapshots, at: Occurrence, consumingIndex: number, pointer: string,
): Cell {
	// Replay follows static reference validation. A declared frame may still be
	// uncommitted, so check availability before querying its cells or writes.
	const frame = frames.get(at.frame);
	if (!frame || frame.index >= consumingIndex)
		reject("occurrence", pointer + "/frame", at);
	const value = selectionAt(frames, at, pointer);
	if (value.status === "absent") reject("occurrence", pointer, at);
	return value;
}

export function verifySelectionRead(
	frames: Snapshots, read: Read, consumingIndex: number, pointer: string,
): void {
	const source = captureSelection(frames, read.from, consumingIndex, pointer + "/from");
	if (frames.get(read.from.frame)!.index !== consumingIndex - 1)
		reject("occurrence", pointer + "/from/frame", read.from);
	if (encodeJson(read.value) !== encodeJson(source))
		reject("occurrence", pointer + "/value", read.from);
}
