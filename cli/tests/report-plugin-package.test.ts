import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { unzipSync } from "fflate";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { parsePluginBundle } from "@mcpjam/sdk/plugin-bundle";

test("the archive imports and runs in an empty directory with no install or ambient login", async () => {
  const cli = fileURLToPath(new URL("..", import.meta.url));
  execFileSync(process.execPath, ["scripts/package-reports.mjs"], { cwd: cli });
  const files = unzipSync(await readFile(path.join(cli, "dist/mcpjam-reports-local.zip")));
  const parsed = await parsePluginBundle({
    list: async () => Object.entries(files).map(([path, bytes]) => ({ path, size: bytes.length })),
    readBytes: async (path, limit) => {
      assert.ok(files[path].length <= limit); return files[path];
    },
  }, { profile: "openai-compatible" });
  assert.equal(parsed.manifest.name, "mcpjam-reports");
  const remote = unzipSync(await readFile(path.join(cli, "dist/mcpjam-reports-remote.zip")));
  const hosted = await parsePluginBundle({
    list: async () => Object.entries(remote).map(([path, bytes]) => ({ path, size: bytes.length })),
    readBytes: async (path, limit) => { assert.ok(remote[path].length <= limit); return remote[path]; },
  }, { profile: "openai-compatible" });
  assert.equal(hosted.manifest.name, parsed.manifest.name);
  for (const bundle of [parsed, hosted]) {
    assert.equal(bundle.manifest.onboarding?.skillPath, "skills/report-setup/SKILL.md");
    assert.equal(bundle.skills.length, 2);
  }
  for (const name of ["report-setup", "evaluate-server"]) {
    const path = `skills/${name}/SKILL.md`;
    assert.deepEqual(remote[path], files[path]);
  }
  const connection = JSON.parse(new TextDecoder().decode(remote["mcp.json"])).mcpServers.reports;
  assert.equal(connection.url, "https://reports.mcpjam.com/mcp");
  assert.deepEqual(connection.extensions["com.openai"].auth, {
    type: "oauth",
    authorizationUrl: "https://login.mcpjam.com/oauth2/authorize",
    tokenUrl: "https://login.mcpjam.com/oauth2/token",
    client: { mode: "cimd" },
  });
  assert.ok(!remote["reports.mjs"]);
  const home = await mkdtemp(path.join(tmpdir(), "reports-package-"));
  const client = new Client({ name: "clean-install", version: "1" });
  try {
    await Promise.all(["reports.mjs", "report-app.html"].map(name => writeFile(path.join(home, name), files[name])));
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(home, "reports.mjs")], cwd: home,
      env: { HOME: home, USERPROFILE: home, MCPJAM_AUTH_FILE: path.join(home, "auth.json") }, stderr: "pipe" }));
    const { tools } = await client.listTools();
    assert.ok(tools.some(t => t.name === "open_report"));
    assert.ok(!tools.some(t => ["connect", "call_tool", "run_eval_suite"].includes(t.name)));
    const result = await client.callTool({ name: "open_report", arguments: {} });
    assert.equal(result.isError, true);
    assert.match(JSON.stringify(result.content), /sign in|login/i);
    const resource = await client.readResource({ uri: "ui://mcpjam-reports/workspace.html" });
    const content = resource.contents[0];
    assert.ok(content && "text" in content && typeof content.text === "string");
    assert.match(content.text, /<script type="module">/);
  } finally { await client.close(); await rm(home, { recursive: true, force: true }); }
});
