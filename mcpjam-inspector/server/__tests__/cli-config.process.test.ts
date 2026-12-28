import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import {
  removeScratch,
  startGuardedServer,
} from "../test/support/guarded-server.js";

it("delivers startup settings only through the authenticated CLI config API", async () => {
  const token = randomUUID();
  const fixture = {
    command: "fixture-command",
    env: { LABEL: "synthetic-startup-setting" },
  };
  const server = await startGuardedServer({
    env: {
      VITE_MCPJAM_HOSTED_MODE: "false",
      DO_NOT_TRACK: "1",
      MCPJAM_SESSION_TOKEN: token,
      MCP_CONFIG_DATA: JSON.stringify({ mcpServers: { sample: fixture } }),
      MCP_INITIAL_TAB: "tools",
    },
  });

  try {
    const url = `${server.baseUrl}/api/mcp-cli-config`;
    expect((await fetch(url)).status).toBe(401);
    const response = await fetch(url, {
      headers: { "X-MCP-Session-Auth": `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toMatchObject({
      config: {
        servers: [{ name: "sample", ...fixture }],
        initialTab: "tools",
      },
    });

    const page = await fetch(`${server.baseUrl}/`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("<title>MCPJam Inspector</title>");
    expect(html).not.toContain(fixture.env.LABEL);
    expect(html).not.toContain("MCP_CLI_CONFIG");
  } finally {
    await server.stop();
    removeScratch(server);
  }
}, 120_000);
