import { BranchWatch } from "./branch-watch";
import { Draw, type Follow } from "./property";
import { SavedCases } from "./saved-cases";

/**
 * Lets `checkProperty` learn from the code it runs. A case that reaches a new
 * branch is saved, and most later cases are small edits of saved ones. `files`
 * are parts of source paths. Call it before the code is imported:
 *
 *     const follow = followBranches("shared/credential-urls");
 *     const { scrubText } = await import("../credential-urls");
 *     await checkProperty(rule, { runs: 5_000, seed: 1, follow });
 */
export function followBranches(...files: string[]): Follow {
  const watch = new BranchWatch(files);
  const saved = new SavedCases();

  return (judge) => {
    watch.read(); // Drops what ran before the first case.
    const run = async (draw: Draw, where: string) => {
      const outcome = await judge(draw, where);
      const did = watch.read();
      for (const label of draw.labels) did.add(`saw:${label}`);
      // Reaching a branch in a case that applies is news of its own, or the
      // search would settle for cases the property skips.
      if (!outcome.skipped) for (const name of [...did]) did.add(`ok:${name}`);
      return { outcome, did };
    };

    return {
      async next(random, where) {
        const start = new Draw(saved.next(random), random);
        const { outcome, did } = await run(start, where);
        const { taken, limits, items } = outcome.draw;
        if (saved.news(did).length > 0) {
          // Code that runs once, such as filling a cache, is not worth saving.
          const again = await run(new Draw(taken), where);
          for (const name of did) if (!again.did.has(name)) did.delete(name);
        }
        saved.learn({ taken, limits, items }, did);
        return outcome;
      },
      found: () => ({ branches: watch.branches(), savedCases: saved.size }),
    };
  };
}
