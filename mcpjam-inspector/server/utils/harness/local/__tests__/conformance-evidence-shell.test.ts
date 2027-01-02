import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";

type Step = { name?: string; run?: string };
const file = new URL("../../../../../../.github/workflows/local-harness-conformance.yml", import.meta.url);
const workflow = parse(readFileSync(file, "utf8")) as { jobs: Record<string, { steps: Step[] }> };

// The step runs under `shell: bash` on every runner, Git Bash on windows-latest.
// Windows has no /bin/bash, and the `bash` first on its PATH is often WSL's,
// which does not inherit this process's environment, so ask Git where it is.
const bash =
  process.platform === "win32"
    ? join(dirname(dirname(dirname(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim()))), "bin", "bash.exe")
    : "/bin/bash";

describe("conformance evidence shell arguments", () => {
  for (const job of ["scenarios", "windows", "codex-scenarios", "runtime-scenarios"]) {
    it.each(["", "1.0.6"])(`${job} records source or published evidence (%s)`, (version) => {
      const script = workflow.jobs[job].steps.find((step) => step.name === "Record conformance evidence")?.run;
      if (!script) throw new Error(`Missing evidence step for ${job}`);
      const output = execFileSync(bash, ["-c", 'node() { printf "%s\\n" "$@"; };\n' + script.replace(/\$\{\{ matrix.platform_key \}\}/g, "darwin-arm64")], {
        encoding: "utf8",
        env: { ...process.env, PACK_VERSION: version, CONFORMANCE_ROOT: "/fixture with spaces", HARNESS: "copilot-cli", TARGET: "darwin-arm64", START_RETRIES: "1" },
      }).trim().split("\n");
      expect(output).toContain("/fixture with spaces/evidence");
      expect(output.includes("--published")).toBe(Boolean(version));
      if (version) expect(output).toContain("/fixture with spaces/published-conformance-input.json");
      // Only the runtime legs retry a harness that never started.
      if (job === "runtime-scenarios") expect(output.slice(output.indexOf("--start-retries"))).toEqual(["--start-retries", "1"]);
      else expect(output).not.toContain("--start-retries");
    });
  }
});
