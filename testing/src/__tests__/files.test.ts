import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, expect, it } from "vitest";
import { sourceFiles } from "../files";
import { checkProperty } from "../property";

let root: string | undefined;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

const LEFT_OUT = ["__tests__", "node_modules", "dist"];

it("lists every source file that ships, at any depth", async () => {
  const report = await checkProperty(
    (draw) => {
      if (root) rmSync(root, { recursive: true, force: true });
      root = mkdtempSync(join(tmpdir(), "source-files-"));
      const wanted: string[] = [];
      draw.list(6, (n) => {
        const folders = draw.list(3, () =>
          draw.pick(["a", "b.ts", "test", ...LEFT_OUT]),
        );
        const name = `f${n}${draw.pick([".ts", ".tsx", ".js", ".test.ts", ".ts.md", ".test-util.ts"])}`;
        mkdirSync(join(root!, ...folders), { recursive: true });
        writeFileSync(join(root!, ...folders, name), "");
        const ships = /^f\d(\.test-util)?\.tsx?$/.test(name);
        const kept = !folders.some((folder) => LEFT_OUT.includes(folder));
        draw.saw(ships && kept ? "listed" : "left out");
        if (ships && kept) wanted.push(join(...folders, name));
      });
      const found = sourceFiles(root, ["dist"]).map((f) => relative(root!, f));
      expect(found.sort()).toEqual(wanted.sort());
    },
    { runs: 200, seed: 1 },
  );
  expect(report.saw.listed).toBeGreaterThan(50);
  expect(report.saw["left out"]).toBeGreaterThan(50);
});

it("skips only what it is told to", () => {
  root = mkdtempSync(join(tmpdir(), "source-files-"));
  mkdirSync(join(root, "dist"));
  writeFileSync(join(root, "dist", "a.ts"), "");
  expect(sourceFiles(root)).toEqual([join(root, "dist", "a.ts")]);
});
