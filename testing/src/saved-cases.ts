import type { Footprint } from "./branch-watch.js";

/** A finished case: its numbers, how high each could go, and its list items. */
export type SavedCase = {
  readonly taken: readonly number[];
  readonly limits: readonly number[];
  readonly items: readonly (readonly [start: number, end: number])[];
};

type Random = () => number;
type Slot = { value: number; limit: number };

const below = (random: Random, size: number) => Math.floor(random() * size);
const pick = <T>(random: Random, from: readonly T[]) =>
  from[below(random, from.length)]!;

/** How often to ignore what was learned, in case it leads nowhere. */
const START_FRESH = 0.1;
/** Chance of one more edit after each edit, so most cases change a little. */
const KEEP_EDITING = 0.65;

/**
 * The cases worth starting from. Each thing seen so far has one owner, the
 * shortest case that does it, and the next case is an edit of an owner.
 */
export class SavedCases {
  private readonly owners = new Map<string, SavedCase>();
  private readonly timesSeen = new Map<string, number>();
  private names: string[] = [];

  get size(): number {
    return new Set(this.owners.values()).size;
  }

  /** What this case did that no case did before. */
  news(footprint: Footprint): string[] {
    return [...footprint].filter((name) => !this.owners.has(name));
  }

  learn(done: SavedCase, footprint: Footprint): void {
    for (const name of footprint) {
      this.timesSeen.set(name, (this.timesSeen.get(name) ?? 0) + 1);
      const owner = this.owners.get(name);
      if (owner && owner.taken.length <= done.taken.length) continue;
      if (!owner) this.names.push(name);
      this.owners.set(name, done);
    }
  }

  /** Numbers to start the next case with. Empty means a fresh random case. */
  next(random: Random): number[] {
    if (this.names.length === 0 || random() < START_FRESH) return [];
    return edit(this.rare(random), this.rare(random), random);
  }

  /** Leans towards what few cases reach, where the unexplored code is. */
  private rare(random: Random): SavedCase {
    const seen = (name: string) => this.timesSeen.get(name) ?? 0;
    const names = [0, 1, 2].map(() => pick(random, this.names));
    const rarest = names.reduce((a, b) => (seen(b) < seen(a) ? b : a));
    return this.owners.get(rarest)!;
  }
}

function slots(saved: SavedCase, start: number, end: number): Slot[] {
  return saved.taken
    .slice(start, end)
    .map((value, at) => ({ value, limit: saved.limits[start + at]! }));
}

/** One list item when there is one, else a few numbers in a row. */
function piece(saved: SavedCase, random: Random): readonly [number, number] {
  if (saved.items.length > 0) return pick(random, saved.items);
  const start = below(random, saved.taken.length + 1);
  return [start, Math.min(saved.taken.length, start + 1 + below(random, 4))];
}

function edit(saved: SavedCase, other: SavedCase, random: Random): number[] {
  let next = slots(saved, 0, saved.taken.length);
  const [start, end] = piece(saved, random);
  const shape = below(random, 8);
  if (shape === 0) next.splice(start, end - start);
  if (shape === 1) {
    const copies = 1 + below(random, 4);
    for (let copy = 0; copy < copies; copy++) {
      next.splice(end, 0, ...slots(saved, start, end));
    }
  }
  if (shape === 2)
    next.splice(start, 0, ...slots(other, ...piece(other, random)));
  // The property draws new random numbers from where the list stops.
  if (shape === 3) next = next.slice(0, start);

  // Always change a value too, unless the shape already changed.
  let again = shape > 3 || random() < KEEP_EDITING;
  while (again && next.length > 0) {
    const slot = pick(random, next);
    slot.value = pick(random, [
      below(random, slot.limit + 1),
      0,
      slot.limit,
      Math.max(0, slot.value - 1),
      Math.min(slot.limit, slot.value + 1),
    ]);
    again = random() < KEEP_EDITING;
  }
  return next.map(({ value }) => value);
}
