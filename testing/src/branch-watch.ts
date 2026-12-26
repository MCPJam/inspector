import { Session, type Profiler } from "node:inspector";

/**
 * What one case did, as a set of names: which branches ran and roughly how
 * often. A name nobody has seen before means the case is worth keeping.
 */
export type Footprint = Set<string>;

/** 1, 2-3, 4-7, 8-15 and so on: ten loops and eleven are the same news. */
const roughly = (count: number) => 32 - Math.clz32(count);

/**
 * Watches the branches of the files whose path contains one of `files`. Stays
 * on until the process ends: after a stop, Node no longer counts the branches
 * of code it has already compiled.
 */
export class BranchWatch {
  private readonly session = new Session();
  /** Every place a branch is known to start, for each function. */
  private readonly starts = new Map<string, Set<number>>();
  private readonly reached = new Set<string>();

  constructor(private readonly files: readonly string[]) {
    this.session.connect();
    this.ask("Profiler.enable");
    this.ask("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: true,
    });
  }

  /** Discard imports and any previous run before measuring this property. */
  begin(): void {
    this.read();
    this.starts.clear();
    this.reached.clear();
  }

  /** The footprint since the last read. */
  read(): Footprint {
    const { result } = this.ask(
      "Profiler.takePreciseCoverage",
    ) as Profiler.TakePreciseCoverageReturnType;
    const footprint: Footprint = new Set();
    for (const script of result) {
      if (!this.files.some((file) => script.url.includes(file))) continue;
      for (const {
        functionName,
        isBlockCoverage,
        ranges,
      } of script.functions) {
        if (ranges[0]?.count && !isBlockCoverage) {
          throw new Error(
            `${functionName || "A function"} in ${script.url} ran before followBranches, so Node does not count its branches. Call followBranches first, then import the file with \`await import\`.`,
          );
        }
        this.addFunction(footprint, script.scriptId, ranges);
      }
    }
    return footprint;
  }

  /** Following nothing looks the same as finding nothing, so it is an error. */
  branches(): number {
    if (this.reached.size === 0) {
      throw new Error(`No code ran in: ${this.files.join(", ")}`);
    }
    return this.reached.size;
  }

  /**
   * Node lists a branch only when its count differs from the code around it.
   * So remember every start it ever lists, and look up the count at each.
   */
  private addFunction(
    footprint: Footprint,
    scriptId: string,
    ranges: Profiler.CoverageRange[],
  ): void {
    if (!ranges[0]?.count) return;
    const name = `${scriptId}:${ranges[0].startOffset}`;
    const starts = this.starts.get(name) ?? new Set();
    this.starts.set(name, starts);
    for (const range of ranges) {
      starts.add(range.startOffset);
      if (range !== ranges[0]) starts.add(range.endOffset);
    }
    for (const start of starts) {
      let count = 0;
      // Outer ranges come first, so the last one that fits is the closest.
      for (const range of ranges) {
        if (range.startOffset <= start && start < range.endOffset) {
          count = range.count;
        }
      }
      if (!count) continue;
      this.reached.add(`${name}:${start}`);
      footprint.add(`${name}:${start}:${roughly(count)}`);
    }
  }

  private ask(method: string, params?: object): unknown {
    let answer: unknown;
    this.session.post(method, params, (error, result) => {
      if (error) throw error;
      answer = result;
    });
    return answer;
  }
}
