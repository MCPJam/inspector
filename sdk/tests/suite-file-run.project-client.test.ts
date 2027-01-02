/**
 * `mcpjam test` runs a suite file on the project's client, as a hosted run of
 * the file does: the client the file names (`target.hosts`), else the
 * project's default client, read as saved.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSuiteFileRunner } from "../src/suite-file-run/run-suite-file.js";
import {
  ProjectClientRefusal,
  discoveryConfig,
  resolveProjectClient,
} from "../src/suite-file-run/project-client.js";
import {
  formatLocalEvalRunSummary,
  renderLocalRunHtmlSection,
} from "../src/suite-file-run/report.js";
import { SuiteFileRunError } from "../src/suite-file-run/errors.js";
import type {
  SuiteFileCaseEngineInput,
  SuiteFileCaseEngineIteration,
} from "../src/suite-file-run/case-engine.js";
import {
  servePolicyTargetFixture,
  type PolicyTargetFixture,
} from "./support/policy-target-fixture.js";

const PLATFORM = "https://platform.test";

type Clients = {
  list: Array<{ id: string; name: string; isDefault?: boolean }>;
  details: Record<
    string,
    { id: string; name: string; config: Record<string, unknown> }
  >;
  /** The skills the project shows; none unless set. */
  skills?: string[];
};

/** The project's `/api/v1` client routes, over `fetch`; a name or an id finds a client. */
function platformFetch(clients: Clients): {
  fetch: typeof fetch;
  paths: string[];
} {
  const paths: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url
    );
    paths.push(url.pathname);
    if (url.pathname === "/api/v1/projects/proj_1/skills") {
      return Response.json({
        items: (clients.skills ?? []).map((id) => ({ id, name: id })),
        nextCursor: null,
      });
    }
    const prefix = "/api/v1/projects/proj_1/clients";
    if (url.pathname === prefix) {
      return Response.json({
        items: clients.list.map((item) => ({
          configId: `cfg_${item.id}`,
          ...item,
        })),
      });
    }
    const reference = decodeURIComponent(url.pathname.slice(prefix.length + 1));
    const detail =
      clients.details[reference] ??
      Object.values(clients.details).find((entry) => entry.name === reference);
    if (!detail) {
      return Response.json(
        { code: "NOT_FOUND", message: "Client not found" },
        { status: 404 }
      );
    }
    return Response.json({
      configId: `cfg_${detail.id}`,
      versionNumber: 3,
      ownerScope: null,
      ...detail,
    });
  }) as typeof fetch;
  return { fetch: fetchImpl, paths };
}

const connection = {
  baseUrl: PLATFORM,
  projectId: "proj_1",
  getAuth: async () => "tok",
};

const SAVED = {
  hostStyle: "chatgpt",
  systemPrompt: "Saved prompt",
  temperature: 0.3,
  modelId: "openai/gpt-5",
  modelSelection: { source: "hosted", modelId: "openai/gpt-5" },
  serverIds: ["srv_saved"],
  optionalServerIds: [],
  computer: { kind: "personal" },
  harness: "claude-code",
  mcpProfile: {
    initialize: { clientInfo: { name: "saved-client", version: "2.0.0" } },
  },
};

describe("resolveProjectClient", () => {
  it.each([
    ["no saved choice", undefined, ["skill_1"], true],
    ["all visible", { mode: "all-visible" }, ["skill_1"], true],
    [
      "all visible, in a project without skills",
      { mode: "all-visible" },
      [],
      false,
    ],
    ["an explicit list", { mode: "explicit", skillIds: ["skill_1"] }, [], true],
    [
      "an explicit empty list",
      { mode: "explicit", skillIds: [] },
      ["skill_1"],
      false,
    ],
  ])(
    "says the client's skills are left out for %s only when there are some",
    async (_label, skillSelection, skills, said) => {
      const { fetch, paths } = platformFetch({
        list: [{ id: "h1", name: "Team default", isDefault: true }],
        details: {
          h1: {
            id: "h1",
            name: "Team default",
            config: {
              hostStyle: "claude",
              ...(skillSelection ? { skillSelection } : {}),
            },
          },
        },
        skills,
      });
      const resolution = await resolveProjectClient({
        connection,
        declaredHosts: [],
        signal: new AbortController().signal,
        fetch,
      });
      if (!resolution.ok) throw new Error(resolution.reason);
      expect(
        resolution.client.notes.some((note) => note.includes("skills"))
      ).toBe(said);
      expect(resolution.client.json.skillSelection).toBeUndefined();
      // An explicit choice answers the question itself; only "all visible" asks the project.
      expect(paths.includes("/api/v1/projects/proj_1/skills")).toBe(
        skillSelection === undefined || skillSelection.mode === "all-visible"
      );
    }
  );

  it("reads the project's default client as saved, without what the run brings itself", async () => {
    const { fetch } = platformFetch({
      list: [
        { id: "h1", name: "Old" },
        { id: "h2", name: "Team default", isDefault: true },
      ],
      details: { h2: { id: "h2", name: "Team default", config: SAVED } },
    });
    const resolution = await resolveProjectClient({
      connection,
      declaredHosts: [],
      signal: new AbortController().signal,
      fetch,
    });
    expect(resolution.ok).toBe(true);
    if (!resolution.ok) return;
    const { client } = resolution;
    expect(client).toMatchObject({
      source: "default",
      id: "h2",
      name: "Team default",
      configId: "cfg_h2",
      versionNumber: 3,
      harness: "claude-code",
    });
    // The suite's servers and the case's model run; the client's own don't.
    expect(client.json).toEqual({
      hostStyle: "chatgpt",
      systemPrompt: "Saved prompt",
      temperature: 0.3,
      modelId: "openai/gpt-5",
      harness: "claude-code",
      mcpProfile: SAVED.mcpProfile,
    });
    expect(client.connection.clientInfo).toMatchObject({
      name: "saved-client",
      version: "2.0.0",
    });
    expect(client.notes).toEqual([
      "its computer and browser, which run only in MCPJam's cloud",
    ]);
  });

  it("says why when the server marks no client as the default", async () => {
    const { fetch } = platformFetch({
      list: [{ id: "h1", name: "Old" }],
      details: {},
    });
    await expect(
      resolveProjectClient({
        connection,
        declaredHosts: [],
        signal: new AbortController().signal,
        fetch,
      })
    ).resolves.toEqual({
      ok: false,
      reason:
        "this MCPJam server doesn't say which client is the project's default",
    });
  });

  it("runs the first client the file names, and notes the others", async () => {
    const { fetch, paths } = platformFetch({
      list: [],
      details: {
        h7: {
          id: "h7",
          name: "Support bot",
          config: { hostStyle: "claude", temperature: 1 },
        },
      },
    });
    const resolution = await resolveProjectClient({
      connection,
      declaredHosts: [{ name: "Support bot" }, { name: "Other" }],
      signal: new AbortController().signal,
      fetch,
    });
    expect(resolution).toMatchObject({
      ok: true,
      client: { source: "file", id: "h7" },
    });
    expect(paths).toEqual([
      "/api/v1/projects/proj_1/clients/Support%20bot",
      // No saved skill choice: the project's skills say whether any are left out.
      "/api/v1/projects/proj_1/skills",
    ]);
    if (resolution.ok) {
      expect(resolution.client.notes).toEqual([
        "the file's other clients (Other), which only `mcpjam cloud eval run --file` runs",
      ]);
    }
  });

  it("has tools discovered with the client's saved visibility settings, as the engine runs them", () => {
    const client = {
      json: {
        respectToolVisibility: false,
        modelVisibleMcpToolResults: { mode: "all" },
      },
    };
    expect(discoveryConfig({ client } as never)).toEqual(client.json);
    // A --host template's settings win, as they do for the engine.
    expect(
      discoveryConfig({
        client,
        host: { json: { respectToolVisibility: true } },
      } as never)
    ).toEqual({
      respectToolVisibility: true,
    });
    expect(discoveryConfig({} as never)).toEqual({});
  });

  it("refuses a client the file names but the project doesn't have, or one with its own agent loop", async () => {
    const { fetch } = platformFetch({
      list: [],
      details: {
        h8: { id: "h8", name: "Looped", config: { agentLoop: "custom" } },
      },
    });
    const signal = new AbortController().signal;
    await expect(
      resolveProjectClient({
        connection,
        declaredHosts: [{ name: "Missing" }],
        signal,
        fetch,
      })
    ).rejects.toMatchObject({
      kind: "notFound",
      message: expect.stringContaining('"Missing"'),
    });
    await expect(
      resolveProjectClient({
        connection,
        declaredHosts: [{ name: "Looped", id: "h8" }],
        signal,
        fetch,
      })
    ).rejects.toBeInstanceOf(ProjectClientRefusal);
  });
});

describe("runSuiteFile on the app's engine, with a platform connection", () => {
  let fixture: PolicyTargetFixture;
  beforeEach(async () => {
    fixture = await servePolicyTargetFixture();
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await fixture.close();
  });

  function suite(hosts = ""): string {
    return `schemaVersion: "2"
mode: agentWorkflow
reportingMode: standard
suite:
  id: s_client
  name: client
target:
  servers:
    - name: notes
${hosts}defaults:
  judge:
    enabled: false
  model: anthropic/claude-haiku-4.5
  iterations: 1
  passThreshold: 1
  validity: {}
cases:
  - id: c_read
    title: reads the note
    steps:
      - id: s1
        kind: prompt
        prompt: Read note 7
`;
  }

  function passed(iterationNumber: number): SuiteFileCaseEngineIteration {
    return {
      iterationNumber,
      status: "completed",
      passed: true,
      toolCalls: [],
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      durationMs: 1,
    };
  }

  function run(source: string, clients: Clients) {
    const { fetch } = platformFetch(clients);
    // Only the platform's client routes; the fixture server is reached directly.
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      return new URL(url).origin === PLATFORM
        ? fetch(input, init)
        : realFetch(input, init);
    });
    const inputs: SuiteFileCaseEngineInput[] = [];
    const runner = createSuiteFileRunner({
      caseEngine: async (input) => {
        inputs.push(input);
        return { iterations: [passed(1)] };
      },
    });
    return {
      inputs,
      result: runner.run(source, {
        servers: {
          notes: { config: { url: fixture.url }, source: "test-binding" },
        },
        inference: {
          mode: "byok",
          providerKeys: { anthropic: "sk-ant-test-key" },
          resolveMcpjam: async () => connection,
        },
      }),
    };
  }

  it("runs the cases on the project's default client and names it", async () => {
    const { inputs, result } = run(suite(), {
      list: [{ id: "h2", name: "Team default", isDefault: true }],
      details: {
        h2: {
          id: "h2",
          name: "Team default",
          config: {
            hostStyle: "chatgpt",
            systemPrompt: "Saved prompt",
            temperature: 0.3,
          },
        },
      },
    });
    const report = await result;
    expect(inputs[0]?.hostConfig).toEqual({
      hostStyle: "chatgpt",
      systemPrompt: "Saved prompt",
      temperature: 0.3,
    });
    expect(report.report.metadata.execution.host.client).toEqual({
      id: "h2",
      name: "Team default",
      source: "default",
      configId: "cfg_h2",
      versionNumber: 3,
    });
    expect(report.report.metadata.execution.settings.systemPrompt).toBe("host");
    expect(formatLocalEvalRunSummary(report.report)).toContain(
      `client "Team default" (the project's default)`
    );
    expect(renderLocalRunHtmlSection(report.report, (text) => text)).toContain(
      `client "Team default" (the project's default)`
    );
  });

  it("falls back to the default client's seed when the server marks none, and says so", async () => {
    const { inputs, result } = run(suite(), {
      list: [{ id: "h1", name: "Old" }],
      details: {},
    });
    const report = await result;
    expect(inputs[0]?.hostConfig).toEqual({
      hostStyle: "claude",
      temperature: 0.7,
    });
    expect(report.warnings).toContain(
      "The cases ran on the default client's starting settings (Claude style, temperature 0.7): this MCPJam server doesn't say which client is the project's default."
    );
  });

  it("runs the client the file names, and refuses one the project doesn't have before the run starts", async () => {
    const hosts = `  hosts:
    - name: Support bot
`;
    const named = run(suite(hosts), {
      list: [],
      details: {
        h7: {
          id: "h7",
          name: "Support bot",
          config: { hostStyle: "claude", temperature: 1 },
        },
      },
    });
    const report = await named.result;
    expect(named.inputs[0]?.hostConfig).toEqual({
      hostStyle: "claude",
      temperature: 1,
    });
    expect(report.report.metadata.execution.declaredHosts).toEqual([
      { name: "Support bot", executed: true },
    ]);
    // The client that ran isn't reported as one that didn't.
    expect(formatLocalEvalRunSummary(report.report)).not.toContain(
      "Declared hosts not executed"
    );
    expect(
      renderLocalRunHtmlSection(report.report, (text) => text)
    ).not.toContain("Declared hosts not executed");

    const missing = run(suite(hosts), { list: [], details: {} });
    const refusal = await missing.result.then(
      () => undefined,
      (error: unknown) => error
    );
    expect(refusal).toBeInstanceOf(SuiteFileRunError);
    expect(refusal).toMatchObject({
      code: "TARGET_UNSUPPORTED",
      category: "usage",
    });
    expect(missing.inputs).toEqual([]);
  });
});
