import type { Charge } from "./budget";
import type { Address, Id, RangeTarget, Segment } from "./model";

type Interval<T> = { start: number; end: number; value: T; max: number };

/** Built once over validated half-open intervals. Each median stores the
 * largest exclusive end in its subtree, so a disjoint prefix can be skipped. */
export class Intervals<T> {
	private entries: Interval<T>[] = [];
	private ready = false;

	add(start: number, end: number, value: T) {
		const previous = this.entries.at(-1);
		if (previous && previous.start === start && previous.end === end && previous.value === value) return;
		this.entries.push({ start, end, value, max: end });
		this.ready = false;
	}

	private prepare(lo: number, hi: number): number {
		if (lo >= hi) return 0;
		const mid = (lo + hi) >>> 1;
		const item = this.entries[mid];
		item.max = Math.max(item.end, this.prepare(lo, mid), this.prepare(mid + 1, hi));
		return item.max;
	}

	build() {
		if (this.ready) return;
		this.entries.sort((a, b) => a.start - b.start);
		this.prepare(0, this.entries.length);
		this.ready = true;
	}

	visit(start: number, count: number, emit: (value: T) => void, visit?: () => void) {
		this.build();
		const entries = this.entries;
		function search(lo: number, hi: number) {
			if (lo >= hi) return;
			visit?.();
			const mid = (lo + hi) >>> 1;
			const item = entries[mid];
			if (item.max <= start) return;
			search(lo, mid);
			// A caller may query at MAX_SAFE_INTEGER. Never add untrusted bounds.
			if (item.start - start >= count) return;
			if (item.end > start) emit(item.value);
			search(mid + 1, hi);
		}
		search(0, entries.length);
	}
}

class Branch<T> {
	readonly children = new Map<Segment, Branch<T>>();
	readonly whole: T[] = [];
	readonly under: T[] = [];
	readonly slices = new Intervals<T>();
	readonly positions = new Intervals<T>();
}

/** Index selected prefixes and occupied intervals without expanding a sparse
 * logical length. A slice below an ancestor only matches a numeric segment. */
export class PathIndex<T> {
	private roots = new Map<Id, Branch<T>>();
	private charge: Charge;

	constructor(charge: Charge) {
		this.charge = charge;
	}

	add(at: Address, value: T, pointer: string, range?: RangeTarget) {
		this.charge(2 + at.path.length * 3, pointer);
		let node = this.roots.get(at.entity);
		if (!node) {
			node = new Branch<T>();
			this.roots.set(at.entity, node);
		}
		for (const key of at.path) {
			if (node.under.at(-1) !== value) node.under.push(value);
			if (typeof key === "number") node.positions.add(key, key + 1, value);
			let child: Branch<T> | undefined = node.children.get(key);
			if (!child) {
				child = new Branch<T>();
				node.children.set(key, child);
			}
			node = child;
		}
		if (range) {
			// Unknown bases can carry a valid selection with very large bounds.
			const end = range.count > Number.MAX_SAFE_INTEGER - range.start
				? Infinity : range.start + range.count;
			node.slices.add(range.start, end, value);
			if (node.under.at(-1) !== value) node.under.push(value);
		} else if (node.whole.at(-1) !== value) node.whole.push(value);
	}

	build() {
		function buildBranch(node: Branch<T>) {
			node.positions.build();
			node.slices.build();
			for (const child of node.children.values()) buildBranch(child);
		}
		for (const root of this.roots.values()) buildBranch(root);
	}

	visit(at: Address, emit: (value: T) => void, range?: RangeTarget, visit?: () => void) {
		function collect(items: readonly T[]) {
			for (const item of items) {
				visit?.();
				emit(item);
			}
		}
		let node = this.roots.get(at.entity);
		for (const key of at.path) {
			if (!node) return;
			collect(node.whole);
			if (typeof key === "number") node.slices.visit(key, 1, emit, visit);
			node = node.children.get(key);
		}
		if (!node) return;
		collect(node.whole);
		if (range) {
			node.slices.visit(range.start, range.count, emit, visit);
			node.positions.visit(range.start, range.count, emit, visit);
		} else collect(node.under);
	}
}
