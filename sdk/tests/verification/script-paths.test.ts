/**
 * The generator scripts find their files from their own location. A checkout
 * path with a space, which a file URL percent-encodes, must not break them.
 */

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SDK = join(dirname(fileURLToPath(import.meta.url)), "../..");

describe("the verification scripts in a checkout whose path has a space", () => {
  const root = mkdtempSync(join(tmpdir(), "mcp jam "));
  const verification = join(root, "sdk", "verification");

  beforeAll(() => {
    mkdirSync(join(root, "sdk", "src"), { recursive: true });
    for (const entry of [
      "scripts",
      "fixtures",
      "inventory",
      "Conformance",
      "sources.lock.json",
    ]) {
      cpSync(join(SDK, "verification", entry), join(verification, entry), {
        recursive: true,
      });
    }
    cpSync(
      join(SDK, "src", "conformance-verified-checks.json"),
      join(root, "sdk", "src", "conformance-verified-checks.json")
    );
  });

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("verified-checks.mjs reads the fixtures and finds its list", () => {
    expect(verification).toContain(" ");
    expect(() =>
      execFileSync("node", ["scripts/verified-checks.mjs", "--check"], {
        cwd: verification,
        stdio: "pipe",
      })
    ).not.toThrow();
  });

  it("inventory.mjs reads the inventory and the Lean excerpts", () => {
    const summary = execFileSync(
      "node",
      ["scripts/inventory.mjs", "--summary"],
      {
        cwd: verification,
        encoding: "utf8",
      }
    );
    expect(summary).toContain("core-2026-07-28");
  });
});
