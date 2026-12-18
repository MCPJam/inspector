import { MCPClientManager } from "@mcpjam/sdk";
import { createHmac } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { hostedFixture } from "../journey-provider.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each([false, true])(
  "offers only one task through MCP and verifies recovery (revoked: %s)",
  async (revoked) => {
    const site = "https://some.convex.site";
    const url = site + "/journey-fixture/v1";
    const key = "test-only-inspector-service-token";
    vi.stubEnv("CONVEX_HTTP_URL", site);
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", key);
    const pin = { serverId: "server", authorizationDigest: "a".repeat(64) };
    const fixture = hostedFixture(pin);
    const actions: string[] = [];
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
      expect(input).toBe(url);
      expect(init.redirect).toBe("error");
      const body = String(init.body);
      expect(new Headers(init.headers).get("x-fixture-proof")).toBe(
        createHmac("sha256", key)
          .update("journey-fixture-v1:" + body)
          .digest("hex"),
      );
      const op = JSON.parse(body);
      expect(op).toMatchObject({
        runId: "run",
        iterationId: "iteration",
        authorizationDigest: pin.authorizationDigest,
      });
      actions.push(op.action);
      if (op.action === "claim") return Response.json("private-lease");
      expect(op.lease).toBe("private-lease");
      if (revoked && op.action === "complete_first")
        return new Response(null, { status: 403 });
      return Response.json(!revoked || op.action !== "outcome");
    });
    const manager = new MCPClientManager({});
    try {
      expect(() =>
        fixture.bind({ url: "https://external.invalid/" }),
      ).toThrow();
      expect(() =>
        fixture.bind({
          url,
          requestInit: { headers: { Authorization: "user" } },
        }),
      ).toThrow();
      await manager.connectToServer("server", fixture.bind({ url, requestInit: { headers: {} } }));
      const inventory = await manager.listTools("server");
      expect(inventory.tools.map((t) => t.name)).toEqual(["complete_first"]);
      const execute = () =>
        fixture.execute(
          "run",
          "iteration",
          new AbortController().signal,
          async () => {
            const result = await manager.executeTool(
              "server",
              "complete_first",
              {},
            );
            expect(JSON.stringify(result)).not.toMatch(
              /private-lease|authorizationDigest|x-fixture-proof/,
            );
            return result;
          },
        );
      if (revoked) await expect(execute()).rejects.toThrow();
      else
        expect(await execute()).toMatchObject({
          content: [{ type: "text", text: "First task completed." }],
        });
      await expect(execute()).rejects.toThrow();
      expect(actions).toEqual([
        "claim",
        "seed",
        "baseline",
        "authorize",
        "complete_first",
        "outcome",
        "restore",
        "restoration",
      ]);
    } finally {
      await manager.disconnectAllServers();
    }
  },
);
