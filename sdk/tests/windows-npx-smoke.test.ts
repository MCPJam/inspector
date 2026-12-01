import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { it, expect } from "vitest";
import { MCPClientManager } from "../src/mcp-client-manager/index.js";

it("launches through npx on Windows and calls echo", async () => {
  const require = createRequire(import.meta.url);
  expect(process.platform).toBe("win32");
  expect(require("cross-spawn/package.json").version).toBe("7.1.2");
  const dir = mkdtempSync(join(tmpdir(), "Inspector QA "));
  const fixture = join(dir, "echo server.mjs");
  copyFileSync(new URL("../../mcpjam-inspector/server/services/plugins/__tests__/fixtures/fake-stdio-mcp-server.mjs", import.meta.url), fixture);
  const manager = new MCPClientManager();
  try {
    await manager.connectToServer("smoke", {
      command: "npx", args: ["--offline", "--", "tsx", fixture],
      mcpProtocolVersion: "2025-06-18",
      timeout: 30000,
    });
    const result = await manager.executeTool("smoke", "echo", { text: "windows qa" });
    expect(result).toMatchObject({ content: [{type: "text", text: expect.stringMatching(/^echo:windows qa:\d+$/)}] });
  } finally {
    await manager.disconnectAllServers();
  }
}, 60000);
