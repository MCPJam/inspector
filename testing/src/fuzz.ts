import { BranchWatch } from "./branch-watch.js";
import { Draw, type Follow } from "./property.js";
import { SavedCases } from "./saved-cases.js";

/**
 * Lets `checkProperty` learn from the code it runs. A case that reaches a new
 * branch is saved, and most later cases are small edits of saved ones. `files`
 * are parts of source paths. Reading the branches after each case is slow, so
 * give the test minutes, not seconds, for a busy machine. Call it before the
 * code is imported:
 *
 *     const follow = followBranches("shared/credential-urls");
 *     const { scrubText } = await import("../credential-urls");
 *     await checkProperty(rule, { runs: 5_000, seed: 1, follow });
 */
export function followBranches(...files: string[]): Follow {
  const watch = new BranchWatch(files);

  return (judge) => {
    watch.read(); // Drops what ran before the first case.
    const saved = new SavedCases();
    const branches = new Set<string>();

    return {
      async next(numbers, where) {
        // `saved` only learns after the case, so this repeats exactly.
        const start = () => {
          const random = numbers();
          return new Draw(saved.next(random), random);
        };
        const outcome = await judge(start, where);
        const { taken, limits, items } = outcome.draw;
        // Learn from a second run only. The first may have set code up, such as
        // an import or a table, and a stopped try may have done it instead.
        const again = await judge(() => {
          // Drops the first run, and any try that ran only part of the case.
          watch.drop();
          return new Draw(taken);
        }, where);
        const did = watch.read();
        for (const label of again.draw.labels) did.add(`saw:${label}`);
        // Reaching a branch in a case that applies is news of its own, or the
        // search would settle for cases the property skips.
        if (!again.skipped) for (const name of [...did]) did.add(`ok:${name}`);
        for (const name of did) {
          const branch = watch.branchOf(name);
          if (branch) branches.add(branch);
        }
        saved.learn({ taken, limits, items }, did);
        return outcome;
      },
      found() {
        // Following nothing looks the same as finding nothing.
        if (branches.size === 0) {
          throw new Error(`No code ran in: ${files.join(", ")}`);
        }
        return { branches: branches.size, savedCases: saved.size };
      },
    };
  };
}
