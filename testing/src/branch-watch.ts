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
  private static readonly session = new Session();
  private static started = false;
  /** Every place a branch is known to start, for each function. */
  private readonly starts = new Map<string, Set<number>>();
  private readonly files: readonly string[];

  constructor(files: readonly string[]) {
    this.files = files;
    // Starting another session would reset coverage mid-case.
    if (BranchWatch.started) return;
    BranchWatch.session.connect();
    this.ask("Profiler.enable");
    this.ask("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: true,
    });
    BranchWatch.started = true;
  }

  /** Forgets what ran since the last read, including where branches start. */
  drop(): void {
    this.take();
  }

  /** The footprint since the last read. */
  read(): Footprint {
    const footprint: Footprint = new Set();
    for (const script of this.take()) {
      for (const { ranges } of script.functions) {
        this.addFunction(footprint, script.scriptId, ranges);
      }
    }
    return footprint;
  }

  /**
   * The followed scripts that ran since the last take. Node says only once
   * that a function ran uncounted, so every take has to check for it.
   */
  private take(): Profiler.ScriptCoverage[] {
    const { result } = this.ask(
      "Profiler.takePreciseCoverage",
    ) as Profiler.TakePreciseCoverageReturnType;
    const followed = result.filter((script) =>
      this.files.some((file) => script.url.includes(file)),
    );
    for (const script of followed) {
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
      }
    }
    return followed;
  }

  /** The branch a name is about, whatever its count, or none for a label. */
  branchOf(name: string): string | undefined {
    return /^(\d+:\d+:\d+):\d+$/.exec(name)?.[1];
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
      footprint.add(`${name}:${start}:${roughly(count)}`);
    }
  }

  private ask(method: string, params?: object): unknown {
    let answer: unknown;
    BranchWatch.session.post(method, params, (error, result) => {
      if (error) throw error;
      answer = result;
    });
    return answer;
  }
}
