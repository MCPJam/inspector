/** What a merge being concluded starts from, for the `--staged` checks. */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function git(args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * While a merge is being concluded, the commit being merged in and its
 * merge-base with HEAD; otherwise undefined.
 */
export function pendingMerge() {
  const found = spawnSync(
    "git",
    ["rev-parse", "-q", "--verify", "MERGE_HEAD"],
    {
      encoding: "utf8",
    },
  );
  if (found.status !== 0) return undefined;
  const theirs = found.stdout.trim();
  return { theirs, base: git(["merge-base", "HEAD", theirs]).trim() };
}

/**
 * `path` as HEAD and `merge.theirs` give it: their three-way merge, keeping
 * both sides of a conflict. It holds what each side added, which neither
 * parent alone does, and holds an edit both made only once.
 */
export function mergedFile(merge, path) {
  const dir = mkdtempSync(join(tmpdir(), "slop-merge-"));
  try {
    const files = ["HEAD", merge.base, merge.theirs].map((ref, i) => {
      const file = join(dir, String(i));
      let content = "";
      try {
        content = git(["show", `${ref}:${path}`]);
      } catch {
        // Not in that commit: added or deleted on one side.
      }
      writeFileSync(file, content);
      return file;
    });
    return git(["merge-file", "-p", "--union", ...files]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
