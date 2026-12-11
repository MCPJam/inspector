/**
 * The candidate startup probe, for real: the Inspector layer's launcher is
 * started by the pack's `bin/node` in probe mode, resolves the bridge's vendor
 * import through its hook into the pack, and the vendor binary answers its
 * version handshake. The fixture packs' `bin/node` is a shell wrapper around
 * this Node (POSIX only), and their vendor binaries are small scripts.
 */
import { chmod, mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { probeRuntimeCandidate } from "../runtime-probe.js";
import { localPackTarget } from "../targets.js";
import { removeTestTree } from "./remove-test-tree.js";

const POSIX = process.platform !== "win32";
const TARGET = localPackTarget()!;
let base: string;

async function exe(path: string, body: string): Promise<void> {
  await writeFile(path, body);
  await chmod(path, 0o755);
}

async function packWithNode(name: string, harness: string): Promise<string> {
  const root = join(base, name, harness);
  await mkdir(join(root, "bin"), { recursive: true });
  await exe(join(root, "bin", "node"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`);
  return root;
}

async function codexPack(name: string, opts: { reports?: string; codexJs?: boolean } = {}): Promise<string> {
  const root = await packWithNode(name, "codex");
  const pkg = join(root, "node_modules", "@openai", "codex");
  await mkdir(join(pkg, "bin"), { recursive: true });
  await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "@openai/codex", version: "0.42.0" }));
  if (opts.codexJs !== false) {
    await writeFile(join(pkg, "bin", "codex.js"), `console.log(${JSON.stringify(`codex-cli ${opts.reports ?? "0.42.0"}`)});\n`);
  }
  return root;
}

async function claudePack(name: string, opts: { sdk?: boolean; cli?: string } = {}): Promise<string> {
  const root = await packWithNode(name, "claude-code");
  if (opts.sdk !== false) {
    const sdk = join(root, "node_modules", "@anthropic-ai", "claude-agent-sdk");
    await mkdir(sdk, { recursive: true });
    await writeFile(
      join(sdk, "package.json"),
      JSON.stringify({ name: "@anthropic-ai/claude-agent-sdk", version: "0.3.0", type: "module", exports: { ".": "./sdk.mjs" } }),
    );
    await writeFile(join(sdk, "sdk.mjs"), "export function query() {}\n");
  }
  const platform = join(root, "node_modules", "@anthropic-ai", `claude-agent-sdk-${TARGET}`);
  await mkdir(platform, { recursive: true });
  await exe(join(platform, "claude"), opts.cli ?? "#!/bin/sh\necho '2.1.7 (Claude Code)'\n");
  return root;
}

async function copilotPack(name: string, opts: { sdk?: boolean } = {}): Promise<string> {
  const root = await packWithNode(name, "copilot-cli");
  const cli = join(root, "node_modules", "@github", "copilot");
  await mkdir(cli, { recursive: true });
  await writeFile(join(cli, "package.json"), JSON.stringify({ name: "@github/copilot", version: "1.0.92" }));
  await writeFile(join(cli, "npm-loader.js"), 'console.log("1.0.92");\n');
  if (opts.sdk !== false) {
    const sdk = join(root, "node_modules", "@github", "copilot-sdk");
    await mkdir(sdk, { recursive: true });
    await writeFile(
      join(sdk, "package.json"),
      JSON.stringify({ name: "@github/copilot-sdk", version: "1.0.11", type: "module", exports: { ".": "./sdk.mjs" } }),
    );
    await writeFile(join(sdk, "sdk.mjs"), "export class CopilotClient {}\n");
  }
  return root;
}

async function opencodePack(name: string, opts: { sdk?: boolean; ripgrep?: boolean } = {}): Promise<string> {
  const root = await packWithNode(name, "opencode");
  const build = join(root, "node_modules", `opencode-${TARGET.replace(/^win32-/, "windows-")}`);
  await mkdir(join(build, "bin"), { recursive: true });
  await writeFile(join(build, "package.json"), JSON.stringify({ name: "opencode-build", version: "1.18.34" }));
  await exe(join(build, "bin", "opencode"), "#!/bin/sh\necho 1.18.34\n");
  if (opts.sdk !== false) {
    const sdk = join(root, "node_modules", "@opencode-ai", "sdk");
    await mkdir(sdk, { recursive: true });
    await writeFile(
      join(sdk, "package.json"),
      JSON.stringify({ name: "@opencode-ai/sdk", version: "1.18.34", type: "module", exports: { "./v2": "./v2.mjs" } }),
    );
    await writeFile(join(sdk, "v2.mjs"), "export function createOpencodeServer() {}\n");
  }
  const ripgrep = join(root, "node_modules", "@vscode", "ripgrep");
  await mkdir(ripgrep, { recursive: true });
  await writeFile(
    join(ripgrep, "package.json"),
    JSON.stringify({ name: "@vscode/ripgrep", version: "1.18.0", type: "module", exports: { ".": "./index.mjs" } }),
  );
  await writeFile(join(ripgrep, "index.mjs"), `export const rgPath = ${JSON.stringify(join(ripgrep, "rg"))};\n`);
  if (opts.ripgrep !== false) await exe(join(ripgrep, "rg"), "#!/bin/sh\n");
  return root;
}

beforeAll(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "mcpjam-probe-test-")));
});
afterAll(async () => {
  await removeTestTree(base);
});

const probe = (harnessId: "claude-code" | "codex" | "copilot-cli" | "opencode", packRoot: string) =>
  probeRuntimeCandidate({ harnessId, packRoot, platform: process.platform as "linux", target: TARGET, layerRuntimeRoot: join(base, "runtime") });

// On Windows the probe runs the pack's `bin/node.exe` and native vendor `.exe`
// files, which these script fixtures cannot stand in for.
describe.skipIf(!POSIX)("the candidate startup probe", () => {
  it("passes a Claude Code pack whose SDK the layer resolves and whose CLI answers", async () => {
    expect(await probe("claude-code", await claudePack("good-claude"))).toEqual({
      ok: true,
      node: process.version,
      vendorVersion: "2.1.7",
    });
  });

  it("fails a Claude Code pack whose agent SDK the layer cannot reach", async () => {
    const result = await probe("claude-code", await claudePack("no-sdk", { sdk: false }));
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/did not start on the candidate pack/) });
  });

  it("fails a Claude Code pack whose native CLI does not answer --version", async () => {
    const result = await probe("claude-code", await claudePack("bad-cli", { cli: "#!/bin/sh\nexit 3\n" }));
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/did not answer --version/) });
  });

  it("passes a Codex pack whose codex.js reports the version it carries", async () => {
    expect(await probe("codex", await codexPack("good-codex"))).toEqual({ ok: true, node: process.version, vendorVersion: "0.42.0" });
  });

  it("passes a Copilot pack whose SDK the layer resolves and whose CLI answers", async () => {
    expect(await probe("copilot-cli", await copilotPack("good-copilot"))).toEqual({
      ok: true,
      node: process.version,
      vendorVersion: "1.0.92",
    });
  });

  it("fails a Copilot pack whose SDK the layer cannot reach", async () => {
    const result = await probe("copilot-cli", await copilotPack("no-copilot-sdk", { sdk: false }));
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/did not start on the candidate pack/) });
  });

  it("fails a Codex pack whose CLI reports another version, or has no codex.js", async () => {
    expect(await probe("codex", await codexPack("wrong-version", { reports: "0.41.0" }))).toMatchObject({
      ok: false,
      message: expect.stringMatching(/did not report @openai\/codex 0\.42\.0/),
    });
    expect(await probe("codex", await codexPack("no-codex-js", { codexJs: false }))).toMatchObject({ ok: false });
  });

  it("passes an OpenCode pack whose SDK and ripgrep the layer resolves and whose CLI reports its build", async () => {
    expect(await probe("opencode", await opencodePack("good-opencode"))).toEqual({
      ok: true,
      node: process.version,
      vendorVersion: "1.18.34",
    });
  });

  it("fails an OpenCode pack whose SDK the layer cannot reach, or whose ripgrep is missing", async () => {
    for (const pack of [await opencodePack("no-opencode-sdk", { sdk: false }), await opencodePack("no-ripgrep", { ripgrep: false })]) {
      expect(await probe("opencode", pack)).toMatchObject({ ok: false, message: expect.stringMatching(/did not start on the candidate pack/) });
    }
  });

  it("fails a pack whose Node cannot run at all", async () => {
    const root = await codexPack("dead-node");
    await exe(join(root, "bin", "node"), "#!/bin/sh\nexit 1\n");
    expect(await probe("codex", root)).toMatchObject({ ok: false });
  });
});
