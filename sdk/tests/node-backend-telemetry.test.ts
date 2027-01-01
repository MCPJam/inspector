import { checkProperty } from "@mcpjam/testing/property";
import { afterEach, expect, it, vi } from "vitest";
import { nodeBackendFetch } from "../src/deployment/node-backend-fetch.js";
import * as settings from "../src/deployment/managed-settings.js";
import { reportingRequest } from "../src/eval-reporting-transport.js";
import { withCliTelemetryPolicy } from "../src/internal/sentry-boundary.js";
import { MCPClientManager } from "../src/mcp-client-manager/MCPClientManager.js";
import { startConformanceRun } from "../src/report-conformance-run.js";
import { createSavedClientRunner } from "../src/saved-client-runner.js";
import {
  createSuiteFileRunner,
  runSuiteFile,
} from "../src/suite-file-run/run-suite-file.js";

vi.hoisted(() => vi.resetModules());
vi.unmock("../src/eval-run-start.js");

const cloud = "https://app.mcpjam.com";
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function post(url: string, headers: HeadersInit) {
  return reportingRequest(
    { timeoutMs: 5000, retryDelaysMs: [0] },
    url,
    { method: "POST", headers, body: "fixture" },
    (value) => value,
    (error) => error.status === 503
  );
}

it("applies the current Node policy only on the two HTTPS Platform API origins", async () => {
  const { cases, saw } = await checkProperty(
    async (draw) => {
      const [url, eligible] = draw.pick([
        [cloud + "/api/v1/projects", true],
        ["https://staging.mcpjam.com/api/v1", true],
        [cloud + "/api/v10/projects", false],
        [cloud + "/api/cli/auth", false],
        ["https://app.mcpjam.com.example.test/api/v1/me", false],
        ["https://custom.example.test/api/v1/me", false],
        ["https://user@app.mcpjam.com/api/v1/me", false],
        ["http://app.mcpjam.com/api/v1/me", false],
        ["https://app.mcpjam.com:8443/api/v1/me", false],
      ] as const);
      const key = draw.pick(["DO_NOT_TRACK", "MCPJAM_TELEMETRY_DISABLED"]);
      const value = draw.pick(["1", "true", "0", "false"]);
      vi.stubEnv("DO_NOT_TRACK", undefined);
      vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", undefined);
      vi.stubEnv(key, value);
      const outgoing: Headers[] = [];
      vi.stubGlobal("fetch", async (target: string, init: RequestInit) => {
        expect(String(target)).toBe(url);
        expect(init).toMatchObject({
          method: "POST",
          body: "fixture",
          redirect: "manual",
        });
        outgoing.push(new Headers(init.headers));
        return Response.json({ ok: true });
      });
      const headers = new Headers({
        Authorization: "Bearer fixture",
        "X-Edge": "edge",
      });
      await expect(post(url, headers)).resolves.toEqual({ ok: true });
      const disabled = eligible && (value === "1" || value === "true");
      expect(outgoing).toHaveLength(1);
      expect(outgoing[0].get("dnt")).toBe(disabled ? "1" : null);
      expect(outgoing[0].get("authorization")).toBe("Bearer fixture");
      expect(outgoing[0].get("x-edge")).toBe("edge");
      expect(headers.has("dnt")).toBe(false);
      draw.saw(!eligible ? "other" : disabled ? "disabled" : "enabled");
    },
    { everyCase: true, maxCases: 72, maxMs: 2000 }
  );
  expect(cases).toBe(72);
  expect(saw).toEqual({ other: 56, disabled: 8, enabled: 8 });
});

it("reevaluates every retry without crossing async contexts or weakening supplied opt-outs", async () => {
  vi.stubEnv("DO_NOT_TRACK", undefined);
  vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", undefined);
  const sent: Record<string, (string | null)[]> = {
    command: [],
    standalone: [],
  };
  let allowed = true;
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    const id = headers.get("x-test");
    if (!id) throw new Error("Missing request label");
    sent[id].push(headers.get("dnt"));
    expect(headers.get("sec-gpc")).toBe("1");
    if (sent[id].length === 1) {
      allowed = false;
      return Response.json({}, { status: 503 });
    }
    return Response.json({ ok: true });
  });
  const send = (id: string) =>
    post(cloud + "/api/v1/projects", {
      "X-Test": id,
      "Sec-GPC": "1",
      DNT: "0",
    });
  await Promise.all([
    withCliTelemetryPolicy(
      () => allowed,
      () => send("command")
    ),
    send("standalone"),
  ]);
  expect(sent).toEqual({ command: ["0", "1"], standalone: ["0", "0"] });
});

it("keeps authenticated saved-client and conformance requests while opting out of API analytics", async () => {
  vi.stubEnv("DO_NOT_TRACK", "1");
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit) => {
    const path = new URL(input).pathname;
    const headers = new Headers(init.headers);
    calls.push(path + ":" + headers.get("dnt"));
    expect(headers.get("authorization")).toBe("Bearer fixture");
    expect(init.redirect).toBe("manual");
    return Response.json({ runId: "fixture" });
  });
  await expect(
    createSavedClientRunner(
      {
        projectId: "project",
        apiKey: "fixture",
        client: "client",
        baseUrl: cloud,
        manager: new MCPClientManager(),
      },
      new AbortController().signal
    )
  ).rejects.toThrow(/no recorded version/);
  await expect(
    startConformanceRun(
      {
        requestedSuites: ["protocol"],
        protocolVersion: "fixture",
        engineVersion: "fixture",
      },
      { apiKey: "fixture", baseUrl: cloud, project: "project" }
    )
  ).resolves.toMatchObject({ runId: "fixture" });
  expect(calls).toEqual([
    "/api/v1/projects/project/clients/client:1",
    "/api/v1/projects/project/conformance-ingest/runs/start:1",
  ]);
});

const suite = `schemaVersion: "2"
mode: agentWorkflow
reportingMode: standard
suite:
  id: fixture
  name: Fixture
target:
  servers:
    - name: notes
defaults:
  judge:
    enabled: false
  model: anthropic/claude-haiku-4.5
  iterations: 1
  passThreshold: 1
  validity: {}
cases:
  - id: c_read
    title: Read a note
    steps:
      - id: s1
        kind: prompt
        prompt: Read a note
`;

it.each(["cli", "sdk"] as const)(
  "preserves the required %s suite start on opt-out",
  async (surface) => {
    vi.stubEnv("DO_NOT_TRACK", "true");
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit) => {
      const path = new URL(input).pathname;
      const headers = new Headers(init.headers);
      expect(headers.get("authorization")).toBe("Bearer fixture");
      expect(init.redirect).toBe("manual");
      seen.push(path + ":" + headers.get("dnt"));
      if (path.endsWith("/clients")) return Response.json({ items: [] });
      return Response.json({ code: "FORBIDDEN" }, { status: 403 });
    });
    const options = {
      surface,
      servers: {
        notes: { config: { url: "https://fixture.invalid" }, source: "test" },
      },
      inference: {
        mode: "byok" as const,
        providerKeys: { anthropic: "sk-ant-fixture" },
        resolveMcpjam: async () => ({
          projectId: "project",
          baseUrl: cloud,
          getAuth: async () => "fixture",
        }),
      },
    };
    const runner = createSuiteFileRunner({
      caseEngine: async () => {
        throw new Error("The refusal must precede execution");
      },
    });
    await expect(
      surface === "sdk"
        ? runSuiteFile(suite, options)
        : runner.run(suite, options)
    ).rejects.toMatchObject({ code: "CREDENTIALS_REJECTED", phase: "setup" });
    expect(seen).toEqual([
      ...(surface === "cli" ? ["/api/v1/projects/project/clients:1"] : []),
      "/api/v1/projects/project/eval-ingest/start-run:1",
    ]);
  }
);

it("keeps mixed opt-outs and refuses to forward credentials on redirects", async () => {
  vi.stubEnv("DO_NOT_TRACK", undefined);
  vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", undefined);
  const policy = vi.spyOn(settings, "deploymentPolicy");
  const sent: Headers[] = [];
  const request = new Request(cloud + "/api/v1/me", {
    headers: { dNt: "0, 1", "Sec-GPC": "1", Authorization: "Bearer fixture" },
  });
  const send = nodeBackendFetch(async (input, init) => {
    expect(init?.redirect).toBe("manual");
    const outgoing = new Request(input, init);
    expect(outgoing.url).toBe(request.url);
    sent.push(outgoing.headers);
    return Response.redirect("https://elsewhere.example.test");
  });
  for (const state of [
    { locked: false },
    { locked: true },
    { locked: false, invalid: "fixture" },
  ]) {
    policy.mockReturnValue(state);
    await expect(send(request)).rejects.toMatchObject({
      code: "BACKEND_REDIRECT_REFUSED",
    });
  }
  expect(sent.map((headers) => headers.get("dnt"))).toEqual(["0, 1", "1", "1"]);
  expect(request.headers.get("dnt")).toBe("0, 1");
  for (const headers of sent) {
    expect(headers.get("sec-gpc")).toBe("1");
    expect(headers.get("authorization")).toBe("Bearer fixture");
  }
});
