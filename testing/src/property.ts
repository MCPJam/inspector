/**
 * Property tests: state a rule, let the machine look for a case that breaks it.
 *
 * Every decision a test makes goes through `Draw`, which records a whole
 * number from 0 to a maximum. A case IS its list of numbers, and that one idea
 * gives us the rest: feeding the list back replays the case, editing the list
 * shrinks it, and counting through every list visits every case.
 *
 * 0 must always be the simplest option, because shrinking walks towards it.
 */

/** Names the rule that broke, or nothing when the case held. */
type Verdict = string | undefined | void;
export type Property = (draw: Draw) => Verdict | Promise<Verdict>;

/**
 * Makes the `Draw` of one case afresh. A retry calls it again, so it has to
 * make the same choices each time.
 */
export type Start = () => Draw;
export type Judge = (start: Start, where: string) => Promise<Outcome>;
export type Follow = (judge: Judge) => {
  /** `numbers` starts the case's random stream over on every call. */
  next(numbers: () => () => number, where: string): Promise<Outcome>;
  found(): { branches: number; savedCases: number };
};

export type PropertyOptions = {
  /** Most times to rerun the property while shortening a failure. */
  shrinkBudget?: number;
  /**
   * Break any case that runs longer than this, even one that never ends.
   * Covers work done before the first `await`.
   */
  maxMs?: number;
} & (
  | {
      runs: number;
      seed: number;
      /** From `followBranches`. Only one guided check can run at a time. */
      follow?: Follow;
    }
  /** Visit every case. Going over `maxCases` fails: a partial visit is no proof. */
  | { everyCase: true; maxCases: number }
  /** Rerun exactly the choices printed in a failure message. */
  | { replay: readonly number[] }
);

export type PropertyReport = {
  cases: number;
  skipped: number;
  /** How many cases reached each `draw.saw` label. */
  saw: Record<string, number>;
  /** With `follow`: branches reached, and cases saved for reaching them. */
  followed?: { branches: number; savedCases: number };
};

class Skip extends Error {}

class InvalidDraw extends RangeError {}

function checkBound(max: number): void {
  if (!Number.isSafeInteger(max) || max < 0) {
    throw new InvalidDraw(
      `Expected a non-negative safe integer bound, got ${max}`,
    );
  }
}

function words(state: number): () => number {
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return (mixed ^ (mixed >>> 14)) >>> 0;
  };
}

/** Seeded and derived from the case number, so any case can run alone. */
function numbersFor(seed: number, index: number): () => number {
  // Keep the original high bits. A separate stream fills the low bits that
  // would otherwise always be zero for choices wider than 32 bits.
  const high = words(
    Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(index + 1, 0xc2b2ae35),
  );
  const low = words(Math.imul(seed, 0xc2b2ae35) + index);
  return () => (high() * 2 ** 21 + (low() >>> 11)) / 2 ** 53;
}

type Source = (() => number) | "exact";

export class Draw {
  readonly taken: number[] = [];
  readonly limits: number[] = [];
  readonly notes: string[] = [];
  readonly labels = new Set<string>();
  /** Where each list item starts and ends in `taken`. */
  readonly items: (readonly [start: number, end: number])[] = [];

  private readonly replay: readonly number[];
  private readonly source?: Source;

  constructor(replay: readonly number[], source?: Source) {
    this.replay = replay;
    this.source = source;
  }

  /** The only source of variety. Both endpoints are included. */
  choice(max: number): number {
    checkBound(max);
    return this.take(max, max + 1);
  }

  private take(max: number, buckets: number): number {
    const at = this.taken.length;
    const recorded = this.replay[at];
    // Only internal candidates may need padding or clamping after an edit.
    if (
      this.source === "exact" &&
      (!Number.isSafeInteger(recorded) || recorded < 0 || recorded > max)
    ) {
      throw new InvalidDraw(
        `Invalid replay at choice ${at}: expected an integer from 0 to ${max}, got ${recorded}`,
      );
    }
    let value = recorded ?? 0;
    if (at >= this.replay.length && typeof this.source === "function") {
      value = Math.floor(this.source() * buckets);
    }
    value = Math.min(value, max);
    this.taken.push(value);
    this.limits.push(max);
    return value;
  }

  /** Put the plainest option first. */
  pick<T>(options: readonly T[]): T {
    if (options.length === 0) this.skip();
    return options[this.choice(options.length - 1)]!;
  }

  /** Up to `max` items, two on average. */
  list<T>(max: number, item: (index: number) => T): T[] {
    return this.collect(max, 2, item);
  }

  /** Up to `max` items, usually more than half of them: for long sequences. */
  many<T>(max: number, item: (index: number) => T): T[] {
    return this.collect(max, max, item);
  }

  /** Asks "one more?" before each item, so shrinking can drop any one of them. */
  private collect<T>(max: number, odds: number, item: (at: number) => T): T[] {
    checkBound(max);
    const items: T[] = [];
    while (items.length < max) {
      const start = this.taken.length;
      // All buckets but one continue, with just one replay encoding.
      if (this.take(1, odds + 1) === 0) break;
      items.push(item(items.length));
      this.items.push([start, this.taken.length]);
    }
    return items;
  }

  /** One line of the story a failure prints. */
  note(line: string): void {
    this.notes.push(line);
  }

  /** Counts cases that reached something, to show the rule was really tested. */
  saw(label: string): void {
    this.labels.add(label);
  }

  /** This case does not apply. It counts as skipped, never as held. */
  skip(): never {
    throw new Skip();
  }
}

export type Outcome = {
  draw: Draw;
  broke?: string;
  error?: Error;
  /** Tells two thrown failures apart while shrinking. */
  site?: string;
  skipped: boolean;
  tooSlow?: boolean;
};

async function runCase(property: Property, draw: Draw): Promise<Outcome> {
  try {
    return { draw, broke: (await property(draw)) || undefined, skipped: false };
  } catch (error) {
    if (error instanceof Skip) return { draw, skipped: true };
    if (error instanceof InvalidDraw) throw error;
    const thrown = error instanceof Error ? error : new Error(String(error));
    draw.note(`threw ${thrown.message}`);
    return {
      draw,
      broke: `threw ${thrown.name}`,
      error: thrown,
      // A thrown string has no stack of its own, so its text has to do.
      site: thrown === error ? throwSite(thrown) : thrown.message,
      skipped: false,
    };
  }
}

/** Include callers of shared helpers, but never the runner's changing call path. */
function throwSite({ stack = "", message }: Error): string {
  // The message comes first in the stack and can hold lines like a frame.
  const at = stack.indexOf(message);
  const frames = stack
    .slice(at < 0 ? 0 : at + message.length)
    .split("\n")
    .filter((line) => /^\s*at /.test(line));
  const end = frames.findIndex((line) =>
    /\bat (?:async )?runCase \(.*[/\\]property\.[jt]s:/.test(line),
  );
  return frames.slice(0, end < 0 ? frames.length : end).join("\n") || message;
}

function isSimpler(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return a.length < b.length;
  const at = a.findIndex((value, index) => value !== b[index]);
  return at >= 0 && a[at]! < b[at]!;
}

/** A completed retry has to repeat all that a stopped attempt recorded. */
function checkRecovery(draw: Draw, stopped: readonly Draw[]): void {
  for (const { taken, limits } of stopped) {
    if (
      taken.some((value, at) => draw.taken[at] !== value) ||
      limits.some((max, at) => draw.limits[at] !== max)
    ) {
      throw new Error(
        "Recovery from a slow case was not deterministic: the retry made different choices. Remove what varies between runs, such as time or random ids.",
      );
    }
  }
}

/** Shortens a failing case while the same rule keeps breaking. */
async function shrink(
  run: (draw: Draw) => Promise<Outcome>,
  found: Outcome,
  budget: number,
): Promise<{ best: Outcome; reruns: number }> {
  let best = found;
  let reruns = 0;
  const tried = new Set([found.draw.taken.join()]);

  const attempt = async (candidate: number[]): Promise<boolean> => {
    const key = candidate.join();
    if (tried.has(key)) return false;
    tried.add(key);
    reruns++;
    const outcome = await run(new Draw(candidate));
    if (outcome.broke !== found.broke) return false;
    if (outcome.site !== found.site) return false;
    if (!isSimpler(outcome.draw.taken, best.draw.taken)) return false;
    best = outcome;
    return true;
  };

  for (let moved = true; moved && reruns < budget;) {
    moved = false;
    // Drop blocks. Halving alone can skip the exact length of one step, so
    // every small size is tried too.
    let size = Math.max(1, best.draw.taken.length >> 1);
    for (; size >= 1; size = size > 8 ? size >> 1 : size - 1) {
      for (let at = 0; at + size <= best.draw.taken.length;) {
        if (reruns >= budget) return { best, reruns };
        const now = best.draw.taken;
        if (await attempt([...now.slice(0, at), ...now.slice(at + size)])) {
          moved = true;
        } else at++;
      }
    }
    // Lower what is left: straight to 0, else the smallest value that breaks.
    for (let at = 0; at < best.draw.taken.length; at++) {
      if (reruns >= budget) return { best, reruns };
      const lowered = (value: number) =>
        best.draw.taken.map((old, index) => (index === at ? value : old));
      if (best.draw.taken[at] === 0) continue;
      if (await attempt(lowered(0))) {
        moved = true;
        continue;
      }
      let holds = 0;
      let breaks = best.draw.taken[at]!;
      while (breaks - holds > 1) {
        if (reruns >= budget) return { best, reruns };
        const middle = holds + Math.floor((breaks - holds) / 2);
        if (await attempt(lowered(middle))) {
          moved = true;
          breaks = middle;
        } else holds = middle;
        if (at >= best.draw.taken.length) break;
      }
    }
  }
  return { best, reruns };
}

export class PropertyFailure extends Error {
  readonly rule: string;
  readonly replay: readonly number[];
  readonly steps: readonly string[];

  constructor(
    rule: string,
    replay: readonly number[],
    steps: readonly string[],
    where: string,
    maxMs?: number,
    cause?: Error,
    incomplete = false,
  ) {
    super(
      [
        `Broke: ${rule}`,
        "Shortest case found:",
        ...steps.map((step, index) => `  ${index + 1}. ${step}`),
        `Rerun it with { replay: [${replay.join(", ")}]${maxMs ? `, maxMs: ${maxMs}` : ""} } (${where})`,
        ...(incomplete
          ? [
              "This replay is incomplete: it did not run too slow again. Rerun with the original options instead.",
            ]
          : []),
      ].join("\n"),
      { cause },
    );
    this.name = "PropertyFailure";
    this.rule = rule;
    this.replay = replay;
    this.steps = steps;
  }
}

/**
 * The list after `draw` when counting through every case, or undefined at the
 * end. Raises the last number that can still go up and drops what follows.
 */
function nextCase(draw: Draw): number[] | undefined {
  for (let at = draw.taken.length - 1; at >= 0; at--) {
    if (draw.taken[at]! < draw.limits[at]!) {
      return [...draw.taken.slice(0, at), draw.taken[at]! + 1];
    }
  }
  return undefined;
}

// Reading precise coverage resets the counters for the whole isolate.
let following = false;

/** Throws a `PropertyFailure` holding the shortest failing case it can find. */
export async function checkProperty(
  property: Property,
  options: PropertyOptions,
): Promise<PropertyReport> {
  // No prototype, so a label such as "constructor" starts uncounted.
  const saw: PropertyReport["saw"] = Object.create(null);
  const report: PropertyReport = { cases: 0, skipped: 0, saw };
  const { maxMs } = options;
  // Loaded when used, because client tests cannot load Node's modules.
  const timer = maxMs && (await import("./time-limit.js"));
  const run = async (draw: Draw, times = 1): Promise<Outcome> => {
    if (!timer) return runCase(property, draw);
    // Capture property exceptions inside the timer. Only a VM interruption
    // can escape runCase and qualify for a retry.
    try {
      return timer.withinTime(maxMs, () => runCase(property, draw), times);
    } catch (error) {
      if (!(error instanceof timer.TooSlow)) throw error;
      return { draw, broke: error.message, skipped: false, tooSlow: true };
    }
  };

  /** One try at a case. `stopped` collects the tries that ran out of time. */
  const attempt = async (
    start: Start,
    stopped: Draw[],
    times?: number,
  ): Promise<Outcome> => {
    const outcome = await run(start(), times);
    if (outcome.tooSlow) {
      stopped.push(outcome.draw);
      return outcome;
    }
    checkRecovery(outcome.draw, stopped);
    if (
      "replay" in options &&
      outcome.draw.taken.length !== options.replay.length
    ) {
      throw new InvalidDraw(
        `Invalid replay: used ${outcome.draw.taken.length} of ${options.replay.length} choices`,
      );
    }
    return outcome;
  };

  /** Whether an exact replay of these choices runs too slow too. */
  const slowAgain = async (replay: readonly number[]): Promise<boolean> => {
    try {
      return !!(await run(new Draw(replay, "exact"))).tooSlow;
    } catch (error) {
      // The replay ran past its last choice.
      if (error instanceof InvalidDraw) return false;
      throw error;
    }
  };

  const fail = async (
    found: Outcome,
    start: Start,
    stopped: Draw[],
    where: string,
  ): Promise<never> => {
    let shrinking = run;
    let budget = "replay" in options ? 0 : (options.shrinkBudget ?? 2_000);
    if (found.tooSlow) {
      // Shorten to a case that is slow by a wide margin when there is one, so
      // that it still fails on a faster machine. Each rerun costs the limit.
      const wide = await attempt(start, stopped, 2);
      if (wide.tooSlow) shrinking = (draw) => run(draw, 2);
      // Take the choices of whichever got furthest. It stays a slow case.
      if (!wide.tooSlow || wide.draw.taken.length > found.draw.taken.length) {
        found = { ...found, draw: wide.draw };
      }
      budget = Math.min(budget, 300);
    }
    const { best, reruns } = await shrink(shrinking, found, budget);
    // An exact replay that got here was just seen to be slow.
    const replay = "replay" in options ? options.replay : best.draw.taken;
    const incomplete =
      found.tooSlow && !("replay" in options) && !(await slowAgain(replay));
    throw new PropertyFailure(
      found.broke!,
      replay,
      best.draw.notes,
      `${where}, ${reruns} reruns to shorten`,
      found.tooSlow ? maxMs : undefined,
      best.error,
      incomplete,
    );
  };

  const judge = async (start: Start, where: string): Promise<Outcome> => {
    const stopped: Draw[] = [];
    let outcome = await attempt(start, stopped);
    // A busy machine can make one run slow, so a slow case has to repeat.
    for (let again = 0; again < 2 && outcome.tooSlow; again++) {
      outcome = await attempt(start, stopped);
    }
    return outcome.broke ? fail(outcome, start, stopped, where) : outcome;
  };

  const count = ({ skipped, draw }: Outcome): void => {
    if (skipped) report.skipped++;
    else {
      report.cases++;
      for (const label of draw.labels) {
        report.saw[label] = (report.saw[label] ?? 0) + 1;
      }
    }
  };

  if ("replay" in options) {
    const start = () => new Draw(options.replay, "exact");
    count(await judge(start, "replay"));
  } else if ("everyCase" in options) {
    let next: number[] | undefined = [];
    let limits: readonly number[] = [];
    for (let visited = 0; next; visited++) {
      if (visited >= options.maxCases) {
        throw new Error(
          `More than ${options.maxCases} cases. Lower the bounds, or use { runs, seed }.`,
        );
      }
      const choices = next;
      const start = () => new Draw(choices);
      const outcome = await judge(start, `case ${visited}`);
      const { draw } = outcome;
      count(outcome);
      // Only the replayed prefix shares a domain with the previous case.
      // A smaller bound can still accept the next value but hide later ones.
      if (
        next.some(
          (value, i) => draw.taken[i] !== value || draw.limits[i] !== limits[i],
        )
      ) {
        throw new Error(
          "The property made different choices on the same case, so not every case can be visited. Remove what varies between runs, such as time or random ids.",
        );
      }
      limits = draw.limits;
      next = nextCase(draw);
    }
  } else {
    const { runs, seed, follow } = options;
    if (follow && following)
      throw new Error(
        "Guided property checks cannot overlap. Await the previous check first.",
      );
    if (follow) following = true;
    try {
      const search = follow?.(judge);
      for (let index = 0; report.cases < runs; index++) {
        if (report.skipped > runs * 10) {
          throw new Error(
            `Gave up: only ${report.cases} of ${index} cases applied.`,
          );
        }
        const numbers = () => numbersFor(seed, index);
        const where = `seed ${seed}, case ${index}`;
        count(
          await (search
            ? search.next(numbers, where)
            : judge(() => new Draw([], numbers()), where)),
        );
      }
      if (search) report.followed = search.found();
    } finally {
      if (follow) following = false;
    }
  }
  if (report.cases === 0)
    throw new Error("Not tested: every case was skipped.");
  return report;
}
