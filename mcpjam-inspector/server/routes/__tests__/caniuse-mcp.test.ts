import { Hono } from "hono";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { bundledHostCompatCatalog } from "@mcpjam/sdk/host-compat";
import { expectTelemetryFields } from "../../../shared/__tests__/explain-telemetry.js";
import { logger } from "../../utils/logger.js";
import { mountCaniuseMcp } from "../caniuse-mcp.js";
import { readPublicHostCatalog } from "../v1/host-catalog.js";

vi.mock("../v1/host-catalog.js", () => ({
  readPublicHostCatalog: vi.fn(async () => ({
    envelope: {
      catalog: bundledHostCompatCatalog(),
      source: "bundled",
      version: 0,
      publishedAt: 0,
    },
  })),
}));

const events = vi.spyOn(logger, "systemEvent").mockImplementation(() => {});
const errors = vi.spyOn(logger, "error").mockImplementation(() => {});
beforeEach(() => {
  events.mockClear();
  errors.mockClear();
});

const app = new Hono();
mountCaniuseMcp(app);
const url = new URL("https://caniuse.dev/mcp");
const send: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  request.headers.set("Host", url.host);
  return app.fetch(request);
};

async function withClient(run: (client: Client) => Promise<void>) {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(url, { fetch: send }));
  try {
    await run(client);
  } finally {
    await client.close();
  }
}

const logged = () =>
  events.mock.calls.map(([event, , payload]) => ({ event, ...payload }));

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

  it("points a display name to the tool that returns its ID", async () => {
    await withClient(async (client) => {
      const getSupport = (args: Record<string, unknown>) =>
        client.callTool({ name: "get_support", arguments: args });
      expect(
        await getSupport({ capability: "ui-extension", clients: ["Codex CLI"] }),
      ).toMatchObject({
        isError: true,
        content: [
          {
            text: `Couldn't find a client with the ID "Codex CLI". Call list_clients to find its ID.`,
          },
        ],
      });
      expect(await getSupport({ capability: "MCP Apps" })).toMatchObject({
        isError: true,
        content: [
          {
            text: `Couldn't find a capability with the slug "MCP Apps". Call search_capabilities to find its slug.`,
          },
        ],
      });
    });
  });

  it("serves the marketplace ownership proof only on caniuse.dev", async () => {
    const path = "/.well-known/openai-apps-challenge";
    const proof = await app.request(path, { headers: { Host: "caniuse.dev" } });
    expect(proof.status).toBe(200);
    expect(proof.headers.get("content-type")).toMatch(/^text\/plain/);
    expect(await proof.text()).toBe("gpCsffamNH8v_tRt_aVatU9BEMG28U4rMu5wxQB1-xE");

    for (const host of ["app.mcpjam.com", "www.caniuse.dev", "localhost"]) {
      const response = await app.request(path, {
        headers: { Host: host, "X-Forwarded-Host": "caniuse.dev" },
      });
      expect(response.status).toBe(404);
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

  it("never reports an unprobed client as lacking a capability", async () => {
    // Every public row in the bundled catalog has been probed, so mark one
    // unprobed here to keep the guarantee under test.
    const bundled = bundledHostCompatCatalog();
    const read = vi.mocked(readPublicHostCatalog);
    const defaultRead = read.getMockImplementation()!;
    read.mockImplementation(async () => ({
      envelope: {
        catalog: {
          hostsById: {
            ...bundled.hostsById,
            opencode: { ...bundled.hostsById.opencode, provenance: "assumed" },
          },
        },
        source: "bundled",
        version: 0,
        publishedAt: 0,
      },
      cacheControl: "no-store",
    }));
    onTestFinished(() => {
      read.mockImplementation(defaultRead);
    });
    await withClient(async (client) => {
      const roster = await client.callTool({
        name: "list_clients",
        arguments: {},
      });
      const ids = (
        roster.structuredContent as { clients: { id: string }[] }
      ).clients.map(({ id }) => id);
      expect(ids).toEqual(expect.arrayContaining(["chatgpt", "claude"]));
      expect(ids).not.toContain("web-chatgpt");
      expect(ids).not.toContain("web-claude");

      const support = await client.callTool({
        name: "get_support",
        arguments: { capability: "ui-extension" },
      });
      const rows = (
        support.structuredContent as {
          clients: { id: string; status: string; profileProvenance: string }[];
        }
      ).clients;
      const assumed = rows.filter(
        (row) => row.profileProvenance === "assumed",
      );
      expect(assumed.map(({ id }) => id)).toContain("opencode");
      expect(assumed.map(({ status }) => status)).not.toContain("unsupported");
      const positiveDefault = await client.callTool({
        name: "get_support",
        arguments: { capability: "run-calls-to-unloaded-tools", clients: ["opencode"] },
      });
      expect(positiveDefault.structuredContent?.clients).toEqual([
        expect.objectContaining({ id: "opencode", status: "untested" }),
      ]);
      // A probed client that lacks it still says so.
      expect(rows).toContainEqual(
        expect.objectContaining({ id: "codex-cli", status: "unsupported" }),
      );
    });
  });

  it("records how each call ended, and reports only our own failures", async () => {
    await withClient(async (client) => {
      await client.callTool({ name: "list_clients", arguments: {} });
      await client.callTool({
        name: "get_support",
        arguments: { capability: "not-a-capability" },
      });
      expect(logged()).toEqual([
        expect.objectContaining({
          event: "caniuse_mcp.tool_call",
          tool: "list_clients",
          outcome: "ok",
          catalogSource: "bundled",
        }),
        expect.objectContaining({
          event: "caniuse_mcp.tool_call",
          tool: "get_support",
          outcome: "invalid_input",
        }),
      ]);
      expect(errors).not.toHaveBeenCalled();

      events.mockClear();
      vi.mocked(readPublicHostCatalog).mockRejectedValueOnce(
        new TypeError("internal detail"),
      );
      const failed = await client.callTool({
        name: "list_clients",
        arguments: {},
      });
      expect(failed.isError).toBe(true);
      expect(JSON.stringify(failed)).not.toContain("internal detail");
      expect(logged()).toEqual([
        expect.objectContaining({ tool: "list_clients", outcome: "error" }),
      ]);
      expect(errors).toHaveBeenCalledOnce();
    });
    for (const outcome of ["ok", "invalid_input", "error"])
      expectTelemetryFields(
        {
          log: "caniuse_mcp.tool_call",
          payload: {
            tool: "get_support",
            outcome,
            catalogSource: "live",
            durationMs: 3,
          },
        },
        ["tool", "outcome", "catalogSource", "durationMs"],
      );
  });

  it("holds no stream open for tools that never change", async () => {
    await withClient(async (client) => {
      expect(client.getServerCapabilities()?.tools?.listChanged).toBe(false);
    });
    events.mockClear();
    const response = await send(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2026-07-28",
        "MCP-Method": "subscriptions/listen",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "subscriptions/listen",
        params: {
          notifications: { toolsListChanged: true },
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    });
    expect(await response.json()).toMatchObject({ error: { code: -32603 } });
    expect(logged()).toEqual([{ event: "caniuse_mcp.request_rejected" }]);
    expect(errors).not.toHaveBeenCalled();
  });
});
