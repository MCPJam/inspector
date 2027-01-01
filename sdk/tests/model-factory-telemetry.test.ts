import { checkProperty } from "@mcpjam/testing/property";
import { afterEach, expect, it, vi } from "vitest";
import { McpjamModelLeaseScope } from "../src/mcpjam-model-lease.js";
import { createModelFromString } from "../src/model-factory-node.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const input = {
  prompt: [
    {
      role: "user" as const,
      content: [{ type: "text" as const, text: "fixture" }],
    },
  ],
};

it("checks the standalone Node environment at lease mint and preserves refused starts", async () => {
  const { cases, saw } = await checkProperty(
    async (draw) => {
      const origin = draw.pick([
        "https://app.mcpjam.com",
        "https://staging.mcpjam.com",
        "https://app.mcpjam.com.example.test",
        "https://app.mcpjam.com:8443",
      ]);
      const key = draw.pick(["DO_NOT_TRACK", "MCPJAM_TELEMETRY_DISABLED"]);
      const value = draw.pick(["1", "true", "0", "false"]);
      const hosted =
        origin === "https://app.mcpjam.com" ||
        origin === "https://staging.mcpjam.com";
      const disabled = value === "1" || value === "true";
      vi.stubEnv("DO_NOT_TRACK", undefined);
      vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", undefined);
      vi.stubEnv(key, disabled ? "0" : "1");
      const sent: Request[] = [];
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        sent.push(new Request(url, init));
        return Response.json(
          { code: "FORBIDDEN", error: "fixture" },
          { status: 403 }
        );
      });
      const model = createModelFromString("mcpjam/anthropic/claude-haiku-4.5", {
        apiKey: "fixture",
        mcpjamBaseUrl: origin,
        mcpjamProject: "demo",
        mcpjamLeaseScope: new McpjamModelLeaseScope(),
      });
      vi.stubEnv(key, value);
      await expect(model.doGenerate(input)).rejects.toMatchObject({
        status: 403,
        code: "FORBIDDEN",
      });
      expect(sent).toHaveLength(1);
      const [mint] = sent;
      expect(mint.url).toBe(origin + "/api/v1/projects/demo/model-leases");
      expect(mint.method).toBe("POST");
      expect(mint.redirect).toBe("error");
      expect(mint.headers.get("authorization")).toBe("Bearer fixture");
      expect(mint.headers.get("dnt")).toBe(hosted && disabled ? "1" : null);
      draw.saw(!hosted ? "custom" : disabled ? "disabled" : "enabled");
    },
    { everyCase: true, maxCases: 32, maxMs: 3000 }
  );
  expect(cases).toBe(32);
  expect(saw).toEqual({ disabled: 8, enabled: 8, custom: 16 });
});

it("keeps direct provider requests independent even at a first-party URL", async () => {
  vi.stubEnv("DO_NOT_TRACK", "1");
  const sent: Request[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    sent.push(new Request(url, init));
    return Response.json(
      {
        type: "error",
        error: { type: "permission_error", message: "fixture" },
      },
      { status: 403 }
    );
  });
  const model = createModelFromString("anthropic/claude-haiku-4.5", {
    apiKey: "fixture",
    baseUrls: { anthropic: "https://app.mcpjam.com/api/v1" },
  });
  await expect(model.doGenerate(input)).rejects.toMatchObject({
    statusCode: 403,
  });
  expect(sent).toHaveLength(1);
  expect(sent[0].url).toBe("https://app.mcpjam.com/api/v1/messages");
  expect(sent[0].headers.has("dnt")).toBe(false);
});
