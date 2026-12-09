import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { afterEach, describe, expect, it } from "vitest";
import { START_FAILURE_EXIT_CODE } from "../conformance/start-failure";

type Step = { id?: string; name?: string; run?: string };
const file = new URL(
  "../../../../../../.github/workflows/local-harness-conformance.yml",
  import.meta.url,
);
const workflow = parse(readFileSync(file, "utf8")) as {
  jobs: Record<string, { steps: Step[] }>;
};
const script = workflow.jobs["runtime-scenarios"].steps.find(
  (step) => step.name === "Runtime conformance",
)?.run;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

/** The step's script, with each conformance run exiting with the next of `codes`. */
function runStep(codes: number[]) {
  if (!script)
    throw new Error("Missing the runtime-scenarios Runtime conformance step");
  const root = mkdtempSync(join(tmpdir(), "runtime-retry-"));
  roots.push(root);
  const workspace = join(root, "workspace-opencode");
  mkdirSync(workspace);
  writeFileSync(join(root, "codes"), codes.join("\n"));
  const output = join(root, "github-output");
  writeFileSync(output, "");
  const stub = [
    'npx() { n=$(( $(wc -l < "$ROOT/calls") + 1 )); echo run >> "$ROOT/calls";',
    '  return "$(sed -n "${n}p" "$ROOT/codes")"; }',
  ].join("\n");
  writeFileSync(join(root, "calls"), "");
  // GitHub's `shell: bash`.
  const result = spawnSync(
    "/bin/bash",
    ["--noprofile", "--norc", "-eo", "pipefail", "-c", `${stub}\n${script}`],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        ROOT: root,
        HOME: join(root, "home"),
        CONFORMANCE_ROOT: root,
        GITHUB_OUTPUT: output,
        HARNESS: "opencode",
        TARGET: "darwin-x64",
      },
    },
  );
  return {
    status: result.status,
    runs: readFileSync(join(root, "calls"), "utf8").split("\n").filter(Boolean)
      .length,
    output: readFileSync(output, "utf8"),
    stdout: result.stdout,
    workspaceKept: existsSync(workspace),
  };
}

describe("the runtime legs' conformance step", () => {
  it("passes a first run without running again", () => {
    expect(runStep([0])).toMatchObject({
      status: 0,
      runs: 1,
      output: "",
      workspaceKept: true,
    });
  });

  it("fails an assertion failure on the first run", () => {
    expect(runStep([1, 0])).toMatchObject({
      status: 1,
      runs: 1,
      output: "",
      workspaceKept: true,
    });
  });

  it("runs once more, from a fresh workspace, when the harness never started", () => {
    const step = runStep([START_FAILURE_EXIT_CODE, 0]);
    expect(step).toMatchObject({
      status: 0,
      runs: 2,
      output: "start_retries=1\n",
      workspaceKept: false,
    });
    expect(step.stdout).toContain(
      "::warning::opencode darwin-x64 never started",
    );
  });

  it("fails when the second run fails, however it fails", () => {
    expect(runStep([START_FAILURE_EXIT_CODE, 1])).toMatchObject({
      status: 1,
      runs: 2,
    });
    expect(
      runStep([START_FAILURE_EXIT_CODE, START_FAILURE_EXIT_CODE]),
    ).toMatchObject({ status: START_FAILURE_EXIT_CODE, runs: 2 });
  });
});
