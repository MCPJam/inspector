import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { beforeEach, afterEach, expect, it } from "vitest";
import { createOpenCode } from "@ai-sdk/harness-opencode";
import { withOpenCodePluginConfig } from "../opencode-bootstrap/plugin-config";

let root: string;
let configRoot: string;
let moduleFile: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "opencode-plugin-config-"));
  configRoot = join(root, "config");
  const original = await createOpenCode().getBootstrap!();
  const recipe = withOpenCodePluginConfig(original);
  const bridge = recipe.files.find((file) => file.path.endsWith("/bridge.mjs"));
  expect(bridge?.content).toContain('if (env.MCPJAM_OPENCODE_API_APPROVAL === "1")');
  for (const file of recipe.files.filter((file) => file.path.includes("/mcpjam-"))) {
    const fullPath = join(root, file.path);
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, file.content);
  }
  const installed = join(root, recipe.bootstrapDir, "mcpjam-plugin-config", "node_modules", "@opencode-ai", "plugin");
  await mkdir(installed, { recursive: true });
  await writeFile(join(installed, "package.json"), JSON.stringify({ version: "1.18.34" }));
  moduleFile = join(root, recipe.bootstrapDir, "mcpjam-seed-config.mjs");
});
afterEach(() => rm(root, { recursive: true, force: true }));

const seed = (workdir?: string, localSource?: string, preserveExisting = false) => promisify(execFile)(process.execPath, [
  "--input-type=module", "-e",
  "import { pathToFileURL } from 'node:url'; const m = await import(pathToFileURL(process.argv[1])); await m.seedConfig(process.argv[2], process.argv[3] || undefined, process.argv[4] || undefined, { preserveExisting: process.argv[5] === 'true' });",
  moduleFile, configRoot, workdir ?? "", localSource ?? "", String(preserveExisting),
]);

it("seeds the hosted Playground config before the native server starts without API approval", async () => {
  const recipe = withOpenCodePluginConfig(await createOpenCode().getBootstrap!());
  const bridge = recipe.files.find((file) => file.path.endsWith("/bridge.mjs"));
  expect(bridge?.content).toContain("else await seedConfig(undefined, workdir, undefined, { preserveExisting: true });\n\t\tconst server = await createOpencodeServer(");
  await seed(undefined, undefined, true);
  expect(JSON.parse(await readFile(join(configRoot, "opencode", "package-lock.json"), "utf8")).packages["node_modules/@opencode-ai/plugin"].version).toBe("1.18.34");
});

it("leaves incompatible existing dependency files untouched in hosted Playground", async () => {
  const target = join(configRoot, "opencode");
  await mkdir(target, { recursive: true });
  const existing = '{"dependencies":{"member-plugin":"1.0.0"}}';
  await writeFile(join(target, "package.json"), existing);
  await seed(undefined, undefined, true);
  expect(await readFile(join(target, "package.json"), "utf8")).toBe(existing);
  expect(await readdir(target)).toEqual(["package.json"]);
});

it("copies the local pack's pinned kit into a clean synthetic home and reuses it", async () => {
  const kit = join(dirname(moduleFile), "mcpjam-plugin-config");
  const target = join(configRoot, "opencode");
  await Promise.all([seed(undefined, kit), seed(undefined, kit)]);
  await writeFile(join(target, "opencode.json"), "{}");
  await seed(undefined, kit);
  expect(await readdir(configRoot)).toEqual(["opencode"]);
  expect(JSON.parse(await readFile(join(target, "node_modules/@opencode-ai/plugin/package.json"), "utf8")).version)
    .toBe("1.18.34");
  expect(await readFile(join(target, "opencode.json"), "utf8")).toBe("{}");
});

it("rejects an incomplete local pack kit before creating the config directory", async () => {
  const kit = join(root, "incomplete-kit");
  await mkdir(kit);
  await expect(seed(undefined, kit)).rejects.toThrow(/Install and lock that dependency/);
  await expect(readdir(configRoot)).rejects.toMatchObject({ code: "ENOENT" });
});

it("publishes the pinned plugin into an empty config under concurrent starts", async () => {
  const target = join(configRoot, "opencode");
  await mkdir(target, { recursive: true });
  await Promise.all([seed(), seed()]);
  const manifest = JSON.parse(await readFile(join(target, "package.json"), "utf8"));
  const lock = JSON.parse(await readFile(join(target, "package-lock.json"), "utf8"));
  expect(manifest.dependencies["@opencode-ai/plugin"]).toBe("1.18.34");
  expect(lock.packages["node_modules/@opencode-ai/plugin"].version).toBe("1.18.34");
  expect(lock.packages["node_modules/cross-spawn"].version).toBe("7.1.2");
  expect(lock.packages["node_modules/effect"].version).toBe("4.0.0-beta.103");
  expect(lock.packages["node_modules/toml"].version).toBe("5.0.1");
  expect(lock.packages["node_modules/zod"].version).toBe("4.6.7");
  expect(await readdir(configRoot)).toEqual([".mcpjam-api-plugin-1.18.34", "opencode"]);
});

it("seeds a member's ordinary settings without changing their contents", async () => {
  const target = join(configRoot, "opencode");
  await mkdir(target, { recursive: true });
  await writeFile(join(target, "opencode.json"), "{}");
  await seed();
  expect(await readFile(join(target, "opencode.json"), "utf8")).toBe("{}");
  const installed = JSON.parse(await readFile(join(target, "node_modules/@opencode-ai/plugin/package.json"), "utf8"));
  expect(installed.version).toBe("1.18.34");
});

it("refuses incompatible member package metadata without changing it", async () => {
  const target = join(configRoot, "opencode");
  await mkdir(target, { recursive: true });
  const existing = '{"dependencies":{"member-plugin":"1.0.0"}}';
  await writeFile(join(target, "package.json"), existing);
  await expect(seed()).rejects.toThrow(/Install and lock that dependency/);
  expect(await readFile(join(target, "package.json"), "utf8")).toBe(existing);
  expect(await readdir(target)).toEqual(["package.json"]);
});

it("refuses an unprepared linked config without writing through it", async () => {
  const linked = join(root, "member-config");
  await mkdir(linked);
  await mkdir(configRoot);
  await symlink(linked, join(configRoot, "opencode"), "dir");
  await expect(seed()).rejects.toThrow(/Install and lock that dependency/);
  expect(await readdir(linked)).toEqual([]);
});

it("keeps prepared dependencies outside a tracked project config and preserves ignore rules", async () => {
  const repo = join(root, "member-repo");
  const config = join(repo, ".opencode");
  await mkdir(config, { recursive: true });
  const git = (...args: string[]) => promisify(execFile)("git", ["-C", repo, ...args]);
  await git("init", "--quiet");
  const ignore = "node_modules\npackage.json\npackage-lock.json\nmember-only.tmp\n";
  await writeFile(join(config, ".gitignore"), ignore);
  await writeFile(join(config, "opencode.json"), "{}");
  await git("add", ".opencode");
  await seed(repo);
  expect((await git("ls-files", "--others", "--exclude-standard")).stdout).toBe("");
  expect(await readFile(join(config, ".gitignore"), "utf8")).toBe(ignore);
  const installed = JSON.parse(await readFile(join(config, "node_modules/@opencode-ai/plugin/package.json"), "utf8"));
  expect(installed.version).toBe("1.18.34");
});
