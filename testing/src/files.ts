import { readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Every `.ts` and `.tsx` file under `dir` that ships, for tests that search the
 * source. Leaves out tests, installed packages and any folder named in `skip`.
 */
export function sourceFiles(
  dir: string,
  skip: readonly string[] = [],
): string[] {
  const skipped = new Set(["node_modules", "__tests__", ...skip]);
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return skipped.has(entry.name) ? [] : sourceFiles(path, skip);
    return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)
      ? [path]
      : [];
  });
}
