import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { bundledHostCompatCatalog } from "@mcpjam/sdk/host-compat";
import { mountCaniuseMcp } from "../caniuse-mcp.js";

vi.mock("../v1/host-catalog.js", () => ({
  readPublicHostCatalog: async () => ({
    envelope: {
      catalog: bundledHostCompatCatalog(),
      source: "bundled",
      version: 0,
      publishedAt: 0,
    },
  }),
}));

const app = new Hono();
mountCaniuseMcp(app);
const url = new URL("https://caniuse.dev/mcp");
const send: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  request.headers.set("Host", url.host);
  return app.fetch(request);
};

describe("public caniuse MCP", () => {
  it("compares public client profiles without authentication", async () => {
    const client = new Client({ name: "test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(url, { fetch: send }),
    );
    try {
      const { tools } = await client.listTools();
      expect(tools.map(({ name }) => name).sort()).toEqual([
        "get_support",
        "list_clients",
        "search_capabilities",
      ]);
      const call = (name: string, args = {}) =>
        client.callTool({ name, arguments: args });
      const roster = await call("list_clients");
      expect(roster.structuredContent?.clients).toContainEqual({
        id: "codex-cli",
        name: "Codex CLI",
      });
      expect(roster.structuredContent?.clients).not.toContainEqual(
        expect.objectContaining({ id: "mcpjam" }),
      );
      const search = await call("search_capabilities", { query: "fullscreen" });
      expect(search.structuredContent?.capabilities).toContainEqual(
        expect.objectContaining({ slug: "mcp-apps-available-display-modes" }),
      );
      const support = await call("get_support", {
        capability: "ui-extension",
        clients: ["chatgpt", "codex-cli"],
      });
      expect(support.structuredContent).toMatchObject({
        catalog: { source: "bundled", version: 0, publishedAt: null },
        capability: { url: "https://caniuse.dev/capabilities/ui-extension" },
        clients: [{ id: "chatgpt" }, { id: "codex-cli" }],
      });
      expect(
        (
          await call("get_support", {
            capability: "ui-extension",
            clients: ["unknown"],
          })
        ).isError,
      ).toBe(true);
    } finally {
      await client.close();
    }
  });

  it("only handles the exact endpoint on configured vanity hosts", async () => {
    for (const host of [
      "app.mcpjam.com",
      "caniuse.dev.example.org",
      "localhost",
    ]) {
      const res = await app.request(url, {
        method: "OPTIONS",
        headers: { Host: host, "X-Forwarded-Host": "caniuse.dev" },
      });
      expect(res.status).toBe(404);
    }
    const headers = {
      Host: "www.caniuse.dev",
      Origin: "https://client.example",
    };
    const preflight = await app.request(url, { method: "OPTIONS", headers });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    expect(
      (await app.request(new URL("/mcp/private", url), { headers })).status,
    ).toBe(404);
    expect((await app.request(url, { headers })).status).toBe(405);
  });
});
