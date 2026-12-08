/**
 * The runtime contract: which packs a build may select (the generated
 * compatibility record), which conformance legs prove it (the plan), and the
 * release gate that refuses to ship a layer that was not run against every
 * pack it may select.
 */
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// eslint-disable-next-line import/extensions -- plain ESM script with a hand-written .d.mts
import {
  parseRuntimeCompat,
  readAdvertisedTargets,
  type RuntimeCompatRecordJson,
} from "../../../../../scripts/local-harness-pack-tables.mjs";
// eslint-disable-next-line import/extensions -- plain ESM script
import { planConformance } from "../../../../../scripts/plan-local-harness-conformance.mjs";
// eslint-disable-next-line import/extensions -- plain ESM script with a hand-written .d.mts
import { releasePacks } from "../../../../../scripts/local-harness-release-packs.mjs";
// eslint-disable-next-line import/extensions -- plain ESM script with a hand-written .d.mts
import { computeConformanceInputsDigest } from "../../../../../scripts/conformance-inputs-digest.mjs";
import { inspectorLayerDigest } from "../inspector-layer.js";
import {
  EXPECTED_PACK_VERSIONS,
  PACK_RECORDS,
  PERMITTED_PACK_RECORDS,
} from "../pack-digests.generated.js";
import {
  compatiblePacksFor,
  parseRuntimeCompatRecord,
  RUNTIME_COMPAT,
} from "../runtime-compat.js";

const execFileP = promisify(execFile);
const COMMITTED = readFileSync(new URL("../runtime-compat.generated.json", import.meta.url), "utf8");
const A = `sha256:${"a".repeat(64)}`;
const B = `sha256:${"b".repeat(64)}`;

describe("the generated compatibility record", () => {
  it("is read the same way by the server and by the scripts", () => {
    const scripts = parseRuntimeCompat(COMMITTED);
    expect(JSON.parse(JSON.stringify(RUNTIME_COMPAT))).toEqual(scripts);
  });

  it("derives the legacy tables from the desired pack, and the permitted one beside them", () => {
    for (const [harnessId, entry] of Object.entries(RUNTIME_COMPAT.harnesses)) {
      for (const [target, slot] of Object.entries(entry.targets)) {
        expect(PACK_RECORDS[harnessId as "codex"][target as "linux-x64"]).toEqual(slot!.desired);
        expect(PERMITTED_PACK_RECORDS[harnessId as "codex"][target as "linux-x64"]).toEqual(slot!.permitted);
        expect(EXPECTED_PACK_VERSIONS[harnessId as "codex"]).toBe(slot!.desired.packVersion);
      }
    }
  });

  it("offers the desired pack first and at most one permitted previous", () => {
    const packs = compatiblePacksFor("codex", "linux-x64");
    expect(packs[0]).toMatchObject({ role: "desired" });
    expect(packs.length).toBeLessThanOrEqual(2);
  });

  it.each([
    ["an unknown schema", { schema: 2, harnesses: {} }, /unknown schema/],
    [
      "a missing conformance stamp",
      { schema: 1, harnesses: { codex: { targets: {} } } },
      /no conformance version/,
    ],
    [
      "an unknown target",
      { schema: 1, harnesses: { codex: { conformance: { version: "" }, targets: { "sunos-sparc": { desired: { packVersion: "1.0.0", treeDigest: A } } } } } },
      /unknown target/,
    ],
    [
      "a desired pack permitted as its own previous",
      { schema: 1, harnesses: { codex: { conformance: { version: "" }, targets: { "linux-x64": { desired: { packVersion: "1.0.0", treeDigest: A }, permitted: { packVersion: "1.0.0", treeDigest: B } } } } } },
      /permits the desired pack/,
    ],
    [
      "two desired versions across targets",
      { schema: 1, harnesses: { codex: { conformance: { version: "" }, targets: {
        "linux-x64": { desired: { packVersion: "1.0.0", treeDigest: A } },
        "darwin-arm64": { desired: { packVersion: "1.0.1", treeDigest: B } },
      } } } },
      /more than one pack version/,
    ],
    [
      "a digest that is not a tree digest",
      { schema: 1, harnesses: { codex: { conformance: { version: "" }, targets: { "linux-x64": { desired: { packVersion: "1.0.0", treeDigest: "md5:x" } } } } } },
      /not a pack reference/,
    ],
  ])("refuses %s at load", (_label, record, error) => {
    expect(() => parseRuntimeCompatRecord(record)).toThrow(error);
  });
});

describe("which conformance legs run", () => {
  const record = parseRuntimeCompat(COMMITTED);
  const desired = (id: string) =>
    Object.values(record.harnesses[id]!.targets)[0]!.desired.packVersion;

  it("runs a pull request's layer against the PINNED published packs, on Linux x64 only", () => {
    const plan = planConformance({ event: "pull_request", record });
    expect(plan.claude_pack_version).toBe(desired("claude-code"));
    expect(plan.codex_pack_version).toBe(desired("codex"));
    expect(JSON.parse(plan.posix_matrix).map((leg: { platform_key: string }) => leg.platform_key)).toEqual(["linux-x64"]);
    expect(JSON.parse(plan.codex_matrix).map((leg: { platform_key: string }) => leg.platform_key)).toEqual(["linux-x64"]);
    expect(plan.run_windows).toBe("false");
  });

  it("builds from source on every platform for a main push", () => {
    const plan = planConformance({ event: "push", record });
    expect(plan.claude_pack_version).toBe("");
    expect(plan.codex_pack_version).toBe("");
    expect(JSON.parse(plan.posix_matrix)).toHaveLength(4);
    expect(JSON.parse(plan.codex_matrix)).toHaveLength(5);
    expect(plan.run_windows).toBe("true");
  });

  it("runs only the harnesses a release's second (permitted) call names", () => {
    const plan = planConformance({ event: "workflow_call", codexVersion: "1.0.0", harnesses: "codex", record });
    expect(plan).toMatchObject({ run_claude: "false", run_codex: "true", run_windows: "false", codex_pack_version: "1.0.0" });
  });

  it.each(["claude_code", "opencode, claude_code"])("rejects an unknown harness in %s", (harnesses) => {
    expect(() => planConformance({ event: "workflow_dispatch", record, harnesses })).toThrow(/Unknown harness "claude_code".*claude-code/);
  });

  it.each(["", "   "])("uses the full default plan for a blank harness selection (%j)", (harnesses) => {
    const options = { event: "workflow_dispatch", record };
    expect(planConformance({ ...options, harnesses })).toEqual(planConformance(options));
  });

  it("refuses a version that is not a pack semver", () => {
    expect(() => planConformance({ event: "workflow_call", codexVersion: "1.0.0; rm -rf", record })).toThrow(/not a pack version/);
  });

  it("blocks exactly the legs whose target the manifest advertises, and a release runs only those", () => {
    const facts = {
      "claude-code": { nativePlatforms: ["darwin", "linux", "win32"] },
      codex: { nativePlatforms: ["darwin", "linux", "win32"], nativeTargets: ["darwin-arm64", "darwin-x64", "linux-x64", "win32-x64"] },
    };
    const legs = (plan: { codex_matrix: string }) =>
      JSON.parse(plan.codex_matrix).map((leg: { platform_key: string; certified: boolean }) => [leg.platform_key, leg.certified]);
    expect(legs(planConformance({ event: "push", record, facts }))).toEqual([
      ["linux-x64", true],
      ["darwin-arm64", true],
      ["linux-arm64", false],
      ["darwin-x64", true],
      ["win32-x64", true],
    ]);
    const release = planConformance({ event: "workflow_call", codexVersion: "1.0.0", certifiedOnly: true, record, facts });
    expect(legs(release).map(([target]: [string]) => target)).toEqual(["linux-x64", "darwin-arm64", "darwin-x64", "win32-x64"]);
    expect(JSON.parse(release.posix_matrix)).toHaveLength(4);
  });

  it("runs no legs for a push that changed no conformance input, and still runs a release's", () => {
    const quiet = planConformance({ event: "push", inputsUnchanged: true, record });
    expect(quiet).toMatchObject({ run_claude: "false", run_codex: "false", run_windows: "false" });
    const release = planConformance({ event: "workflow_call", claudeVersion: "1.0.0", inputsUnchanged: true, record });
    expect(release).toMatchObject({ run_claude: "true", run_codex: "true" });
    // Even read as a push (a called run's github context is its caller's), a
    // run that names packs checks them: no push run ever did.
    const named = planConformance({ event: "push", claudeVersion: "1.0.7", codexVersion: "1.0.3", inputsUnchanged: true, record });
    expect(named).toMatchObject({ run_claude: "true", run_codex: "true", run_windows: "true" });
    const candidate = planConformance({ event: "push", codexVersion: "1.0.4", harnesses: "codex", inputsUnchanged: true, record });
    expect(candidate).toMatchObject({ run_claude: "false", run_codex: "true" });
  });

  it("runs darwin-x64 as x64 Node on an Apple Silicon runner", () => {
    const plan = planConformance({ event: "push", record });
    for (const matrix of [plan.posix_matrix, plan.codex_matrix]) {
      const leg = JSON.parse(matrix).find((entry: { platform_key: string }) => entry.platform_key === "darwin-x64");
      expect(leg).toMatchObject({ runner: "macos-latest", node_arch: "x64", node_dist: "darwin-x64" });
    }
  });

  it("moves every macOS leg, and only those, to the runner a release names", () => {
    const runnersByTarget = (plan: { posix_matrix: string; codex_matrix: string; runtime_matrix: string }) =>
      [plan.posix_matrix, plan.codex_matrix, plan.runtime_matrix]
        .flatMap((matrix) => JSON.parse(matrix) as Array<{ platform_key: string; runner: string }>)
        .map(({ platform_key, runner }) => [platform_key, runner]);
    const github = runnersByTarget(planConformance({ event: "push", record }));
    const moved = runnersByTarget(planConformance({ event: "push", record, macosRunner: "blacksmith-6vcpu-macos-latest" }));
    expect(moved.length).toBe(github.length);
    expect(moved.some(([target]) => target.startsWith("darwin-"))).toBe(true);
    moved.forEach(([target, runner], index) => {
      expect(runner, target).toBe(target.startsWith("darwin-") ? "blacksmith-6vcpu-macos-latest" : github[index][1]);
    });
    expect(() => planConformance({ event: "push", record, macosRunner: "macos-latest\nrm -rf" })).toThrow(/not a runner label/);
  });

  describe("every other local runtime", () => {
    const legs = (plan: { runtime_matrix: string }) =>
      (JSON.parse(plan.runtime_matrix) as Array<{ harness: string; platform_key: string; pack_version: string }>)
        .filter((leg) => leg.harness === "copilot-cli");

    it("runs the gateway turn on each target its definition advertises, from source on a main push", () => {
      const plan = legs(planConformance({ event: "push", record }));
      expect(plan.map((leg) => leg.platform_key).sort()).toEqual([...readAdvertisedTargets("copilot-cli")].sort());
      expect(plan.every((leg) => leg.pack_version === "")).toBe(true);
    });

    it("runs a pull request on Linux x64, against its pinned pack or one built from source", () => {
      const pinned = Object.values(record.harnesses["copilot-cli"]?.targets ?? {})[0]?.desired.packVersion ?? "";
      expect(legs(planConformance({ event: "pull_request", record }))).toMatchObject([
        { platform_key: "linux-x64", pack_version: pinned },
      ]);
    });

    it("runs a call only against the pack it names", () => {
      expect(legs(planConformance({ event: "workflow_call", record }))).toEqual([]);
      const named = legs(planConformance({ event: "workflow_call", harnesses: "copilot-cli", runtimeVersions: "copilot-cli=1.2.3", record }));
      expect(named.length).toBeGreaterThan(0);
      expect(named.every((leg) => leg.pack_version === "1.2.3")).toBe(true);
      expect(legs(planConformance({ event: "workflow_call", harnesses: "codex", runtimeVersions: "copilot-cli=1.2.3", record }))).toEqual([]);
    });

    it.each([["codex=1.0.0"], ["copilot-cli=1.0"], ["copilot-cli=1.0.0=2"], ["copilot-cli"]])(
      "refuses %s as another runtime's pack",
      (runtimeVersions) => {
        expect(() => planConformance({ event: "workflow_call", runtimeVersions, record })).toThrow(/not a/);
      },
    );
  });
});

describe("the packs a release selects", () => {
  // Built here rather than read from the committed record, which gains a pin
  // for each runtime as its first pack is released.
  const slot = (desired: string, permitted?: string) => ({
    desired: { packVersion: desired, treeDigest: A },
    ...(permitted ? { permitted: { packVersion: permitted, treeDigest: B } } : {}),
  });
  const baseline: RuntimeCompatRecordJson = {
    schema: 1,
    harnesses: {
      "claude-code": { conformance: { version: "" }, targets: { "linux-x64": slot("1.0.7", "1.0.6") } },
      codex: { conformance: { version: "" }, targets: { "linux-x64": slot("1.0.3") } },
      "copilot-cli": { conformance: { version: "" }, targets: {} },
    },
  };

  it("names every other local runtime's packs as pairs, and keeps the key unchanged until one has a pack", () => {
    const today = releasePacks(baseline);
    expect(today).toMatchObject({ runtime_desired: "", runtime_permitted: "", key: "1.0.7/1.0.3/1.0.6/" });

    const pinned = structuredClone(baseline);
    pinned.harnesses["copilot-cli"] = {
      conformance: { version: "" },
      targets: { "linux-x64": { desired: { packVersion: "1.0.1", treeDigest: A }, permitted: { packVersion: "1.0.0", treeDigest: B } } },
    };
    const packs = releasePacks(pinned);
    expect(packs).toMatchObject({ runtime_desired: "copilot-cli=1.0.1", runtime_permitted: "copilot-cli=1.0.0" });
    expect(packs.permitted_harnesses.split(",")).toContain("copilot-cli");
    expect(packs.key).toBe(`${today.key}/copilot-cli=1.0.1/copilot-cli=1.0.0`);
  });
});

describe("the release gate's conformance evidence", () => {
  const script = new URL("../../../../../scripts/check-local-harness-release.mjs", import.meta.url);
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "mcpjam-evidence-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** One evidence record per advertised target, optionally skipping one. */
  async function writeEvidence(opts: { skip?: string; layer?: string | null; inputs?: string } = {}) {
    await rm(dir, { recursive: true, force: true });
    const { mkdir } = await import("node:fs/promises");
    await mkdir(dir, { recursive: true });
    // Every harness the record pins a pack for, on every target its manifest
    // advertises: the gate asks for exactly that, so a harness's first pin
    // must not need this fixture edited.
    const advertised: Record<string, string[]> = Object.fromEntries(
      Object.entries(RUNTIME_COMPAT.harnesses)
        .filter(([, harness]) => Object.keys(harness.targets).length > 0)
        .map(([harnessId]) => [harnessId, readAdvertisedTargets(harnessId)]),
    );
    for (const [harnessId, targets] of Object.entries(advertised)) {
      for (const target of targets) {
        if (opts.skip === `${harnessId}/${target}`) continue;
        const slot = RUNTIME_COMPAT.harnesses[harnessId as "codex"].targets[target as "linux-x64"]!;
        for (const ref of [slot.desired, ...(slot.permitted ? [slot.permitted] : [])]) {
          await writeFile(
            join(dir, `conformance-evidence-${harnessId}-${target}-${ref.treeDigest.slice(7, 15)}.json`),
            JSON.stringify({
              schema: "mcpjam.local-harness-conformance/1",
              result: "passed",
              harnessId,
              target,
              pack: { treeDigest: ref.treeDigest, packVersion: ref.packVersion },
              layerDigest: opts.layer !== undefined && harnessId === "codex" ? opts.layer : inspectorLayerDigest(harnessId as "codex"),
              commit: "c0ffee",
              ...(opts.inputs !== undefined ? { conformanceInputs: opts.inputs } : {}),
              run: `https://github.com/MCPJam/inspector/actions/runs/${harnessId.length}`,
            }),
          );
        }
      }
    }
  }

  async function gate(extra: string[] = []) {
    const run = `import { checkRelease } from ${JSON.stringify(script.href)}; await checkRelease(process.argv.slice(1));`;
    try {
      const { stdout } = await execFileP(process.execPath, ["--input-type=module", "-e", run, "--", "--version", "9.9.9", "--evidence", dir, "--commit", "c0ffee", ...extra], {
        cwd: fileURLToPath(new URL("../../../../../", import.meta.url)),
      });
      return { code: 0, out: stdout };
    } catch (error) {
      const failed = error as { code: number; stdout: string; stderr: string };
      return { code: failed.code, out: `${failed.stdout}${failed.stderr}` };
    }
  }

  it("passes when this commit's layer ran against every selected pack, and writes the contract", async () => {
    await writeEvidence();
    const contractPath = join(dir, "..", `runtime-contract-${process.pid}.json`);
    const result = await gate(["--contract", contractPath]);
    expect(result.out).toMatch(/target\(s\) ready/);
    expect(result.code).toBe(0);
    const contract = JSON.parse(await readFile(contractPath, "utf8"));
    expect(contract).toMatchObject({
      schema: "mcpjam.local-harness-runtime-contract/1",
      inspectorVersion: "9.9.9",
      commit: "c0ffee",
    });
    expect(contract.harnesses.codex.layerDigest).toBe(inspectorLayerDigest("codex"));
    expect(contract.harnesses.codex.targets["linux-x64"].desired).toEqual({
      ...RUNTIME_COMPAT.harnesses.codex.targets["linux-x64"]!.desired,
      evidence: "https://github.com/MCPJam/inspector/actions/runs/5",
    });
    await rm(contractPath, { force: true });
  }, 120_000);

  it("blocks a release with a target nobody ran", async () => {
    await writeEvidence({ skip: "codex/darwin-arm64" });
    const result = await gate();
    expect(result.code).not.toBe(0);
    expect(result.out).toMatch(/no conformance evidence for codex darwin-arm64/);
  }, 120_000);

  it("blocks evidence gathered with a different layer than this commit compiles", async () => {
    await writeEvidence({ layer: `sha256:${"9".repeat(64)}` });
    const result = await gate();
    expect(result.code).not.toBe(0);
    expect(result.out).toMatch(/no conformance evidence for codex linux-x64: this commit's Inspector layer/);
  }, 120_000);

  it("blocks evidence from a different commit", async () => {
    await writeEvidence();
    const result = await gate(["--commit", "deadbeef"]);
    expect(result.code).not.toBe(0);
  }, 120_000);

  it("accepts evidence from an earlier commit whose conformance inputs are this one's", async () => {
    await writeEvidence({ inputs: computeConformanceInputsDigest() });
    const result = await gate(["--commit", "deadbeef"]);
    expect(result.out).toMatch(/target\(s\) ready/);
    expect(result.code).toBe(0);
  }, 120_000);

  it("blocks evidence from an earlier commit whose conformance inputs differ", async () => {
    await writeEvidence({ inputs: `sha256:${"9".repeat(64)}` });
    const result = await gate(["--commit", "deadbeef"]);
    expect(result.code).not.toBe(0);
    expect(result.out).toMatch(/no conformance evidence for/);
  }, 120_000);
});
