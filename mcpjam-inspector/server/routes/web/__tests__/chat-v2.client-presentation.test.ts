/**
 * The Playground's turn path presents its client through
 * `resolveClientPresentation` (HARN-266) without changing what it sends. The
 * same fixtures run through `/api/web/chat-v2`, locally and hosted, and each
 * turn must advertise the same MCP `initialize` capabilities and hand its
 * model the same tools. The expected values below were captured from the
 * turn path before it called the resolver, so a difference here is a
 * behavior change.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

const m = vi.hoisted(() => ({
  prepareChatV2: vi.fn(),
  handleModel: vi.fn(),
  fetchHostRuntimeConfig: vi.fn(),
  fetchScenarioRuntimeConfig: vi.fn(),
  /** The saved client every resolution of this turn returns. */
  runtimeConfig: {} as Record<string, unknown>,
  hosted: false,
}));

vi.mock("../../../config.js", async (original) => ({
  ...(await original<typeof import("../../../config.js")>()),
  get HOSTED_MODE() {
    return m.hosted;
  },
}));

vi.mock("convex/browser", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    ConvexHttpClient: class {
      setAuth() {}
      async mutation() {
        return {
          hostId: "chat-host",
          environment: { environmentId: "chat-environment" },
        };
      }
      async query(
        ref: Parameters<typeof getFunctionName>[0],
        args: { environmentId?: string; serverOverrideIds?: string[] },
      ) {
        const name = getFunctionName(ref);
        if (name === "hostConfigsV2:getProjectDefault") return null;
        if (name === "projects:getProjectCapabilities")
          return { projectRole: "admin" };
        return {
          specVersion: 1,
          environmentOrigin: "adhoc",
          environmentRef: {
            environmentId: args.environmentId ?? "chat-environment",
            name: "Chat",
            revision: 1,
          },
          host: { hostId: "chat-host", runtimeConfig: m.runtimeConfig },
          servers: {
            effectiveServerIds: args.serverOverrideIds ?? ["server-1"],
          },
          skills: [],
          pluginVersions: [],
          selectedSecretIds: [],
          serverConfigHashes: {},
        };
      }
    },
  };
});

vi.mock("ai", async () => ({
  ...(await vi.importActual<typeof import("ai")>("ai")),
  convertToModelMessages: vi.fn((messages) => messages),
}));

vi.mock("@mcpjam/sdk", async () => ({
  ...(await vi.importActual<typeof import("@mcpjam/sdk")>("@mcpjam/sdk")),
  isMCPAuthError: vi.fn().mockReturnValue(false),
  MCPClientManager: vi.fn().mockImplementation(function () {
    return {
      setElicitationCallback: vi.fn(),
      setMrtrInputCollector: vi.fn(),
      disconnectAllServers: vi.fn(),
      listTools: vi.fn().mockResolvedValue({ tools: [] }),
      readResource: vi.fn().mockResolvedValue({ contents: [] }),
    };
  }),
}));

vi.mock("../../../utils/chat-v2-orchestration.js", async () => ({
  ...(await vi.importActual<
    typeof import("../../../utils/chat-v2-orchestration.js")
  >("../../../utils/chat-v2-orchestration.js")),
  prepareChatV2: m.prepareChatV2,
}));

vi.mock("../../../utils/mcpjam-stream-handler.js", () => ({
  handleMCPJamFreeChatModel: m.handleModel,
  warnIfChatAbortSignalMissing: () => {},
}));

vi.mock("../../../utils/chat-ingestion.js", async () => ({
  ...(await vi.importActual<typeof import("../../../utils/chat-ingestion.js")>(
    "../../../utils/chat-ingestion.js",
  )),
  persistChatSessionToConvex: vi.fn(),
  pickEnrichmentHeaders: vi.fn(() => ({})),
}));

vi.mock("../../../utils/host-runtime-config.js", () => ({
  fetchHostRuntimeConfig: m.fetchHostRuntimeConfig,
}));

vi.mock("../../../utils/scenario-runtime-config.js", async () => ({
  ...(await vi.importActual<
    typeof import("../../../utils/scenario-runtime-config.js")
  >("../../../utils/scenario-runtime-config.js")),
  fetchScenarioRuntimeConfig: m.fetchScenarioRuntimeConfig,
}));

vi.mock("../apps.js", () => ({ default: new Hono() }));

vi.mock("@/shared/types", async () => ({
  ...(await vi.importActual<typeof import("@/shared/types")>("@/shared/types")),
  isMCPJamProvidedModel: vi.fn().mockReturnValue(true),
}));

import { MCPClientManager } from "@mcpjam/sdk";
import { HOSTED_ELICITATION_VERSION } from "@/shared/hosted-elicitation";
import { HOSTED_MRTR_VERSION } from "@/shared/mrtr-continuation";
import { createWebTestApp, postJson } from "./helpers/test-app.js";

/** What a Playground sends for the client it shows: both input modes, the OpenAI form claims and the Apps extension. */
const REQUESTED_CAPABILITIES = {
  roots: { listChanged: true },
  elicitation: { form: {}, url: {} },
  extensions: {
    "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] },
    "openai/elicitation": { form: {} },
    "openai/form": {},
  },
  experimental: { "openai/form": {} },
};

/** What the saved client declares, different from the request so the winner shows. */
const SAVED_CAPABILITIES = {
  sampling: {},
  elicitation: { form: {} },
  extensions: {
    "io.modelcontextprotocol/ui": {},
    "openai/elicitation": { form: {} },
  },
};

const BUILT_IN_TOOL_IDS = ["web_search", "list_project_servers"];

const savedClient = (forms: boolean) => ({
  hostId: "host-1",
  hostStyle: "chatgpt",
  modelId: "openai/gpt-5-mini",
  systemPrompt: "",
  temperature: 0,
  requireToolApproval: false,
  selectedServerIds: ["server-1"],
  builtInToolIds: BUILT_IN_TOOL_IDS,
  clientCapabilities: SAVED_CAPABILITIES,
  mcpProfile: {
    profileVersion: 1,
    apps: {
      pluginExtensions: forms
        ? { enabled: true, capabilities: { forms: true } }
        : { enabled: false },
    },
  },
});

const turnBody = {
  projectId: "project-1",
  selectedServerIds: ["server-1"],
  chatSessionId: "chat-1",
  messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
  model: { id: "openai/gpt-5-mini", provider: "openai", name: "GPT-5 Mini" },
  clientCapabilities: REQUESTED_CAPABILITIES,
  builtInToolIds: BUILT_IN_TOOL_IDS,
  eventTools: { servers: [{ name: "Server", events: ["flight.delayed"] }] },
};

/** What the turn handed the MCP client per server, and the tools it handed the model. */
async function sendTurn(body: Record<string, unknown>) {
  const { app, token } = createWebTestApp();
  const response = await postJson(
    app,
    "/api/web/chat-v2",
    { ...turnBody, ...body },
    token,
  );
  expect(response.status).toBe(200);
  const servers = vi.mocked(MCPClientManager).mock.calls.at(-1)?.[0] as
    Record<string, Record<string, unknown>> | undefined;
  const initialize = Object.fromEntries(
    Object.entries(servers ?? {}).map(([serverId, config]) => [
      serverId,
      {
        capabilities: config.capabilities,
        clientCapabilities: config.clientCapabilities,
        modernClientCapabilities: config.modernClientCapabilities,
      },
    ]),
  );
  const prepared = m.prepareChatV2.mock.calls.at(-1)?.[0] as
    | { eventTools?: unknown; builtInTools?: Record<string, unknown> }
    | undefined;
  return {
    initialize,
    eventTools: prepared?.eventTools,
    builtInTools: Object.keys(prepared?.builtInTools ?? {}).sort(),
  };
}

describe("the Playground's turn presents its client as before", () => {
  const originalFetch = global.fetch;
  const originalConvexHttpUrl = process.env.CONVEX_HTTP_URL;
  afterEach(() => {
    global.fetch = originalFetch;
    vi.unstubAllEnvs();
    if (originalConvexHttpUrl === undefined) delete process.env.CONVEX_HTTP_URL;
    else process.env.CONVEX_HTTP_URL = originalConvexHttpUrl;
  });

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CONVEX_HTTP_URL = "https://example.convex.site";
    vi.stubEnv("CONVEX_URL", "https://example.convex.cloud");
    m.runtimeConfig = {};
    m.hosted = false;
    m.prepareChatV2.mockResolvedValue({
      allTools: {},
      enhancedSystemPrompt: "system",
      resolvedTemperature: 0.7,
    });
    m.handleModel.mockImplementation(
      async (options: { onStreamComplete?: () => void }) => {
        options.onStreamComplete?.();
        return new Response("ok", { status: 200 });
      },
    );
    m.fetchHostRuntimeConfig.mockImplementation(async () => ({
      ok: true,
      config: m.runtimeConfig,
    }));
    m.fetchScenarioRuntimeConfig.mockImplementation(async () => ({
      ok: true,
      config: m.runtimeConfig,
    }));
    global.fetch = vi.fn(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/agent-browser/assert_web_writable"))
        return Response.json({ writable: true });
      if (url.endsWith("/web/authorize-project"))
        return Response.json({ ok: true, chatEnvironmentVersion: 1 });
      if (url.endsWith("/web/authorize-batch")) {
        const payload = JSON.parse(String(init?.body ?? "{}")) as {
          serverIds?: string[];
          projectId?: string;
        };
        return Response.json({
          results: Object.fromEntries(
            (payload.serverIds ?? []).map((serverId) => [
              serverId,
              {
                ok: true,
                role: "member",
                accessLevel: "shared_chat",
                permissions: { chatOnly: false },
                internalLogContext: {
                  authType: "signedIn",
                  userId: "u-alice",
                  projectId: payload.projectId ?? null,
                },
                serverConfig: {
                  transportType: "http",
                  url: `https://${serverId}.example.com/mcp`,
                  headers: {},
                  useOAuth: false,
                },
              },
            ]),
          ),
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;
  });

  it("an ad hoc Playground turn sends its own capabilities, event tools and built-in tools", async () => {
    expect(await sendTurn({})).toMatchInlineSnapshot(`
      {
        "builtInTools": [
          "list_project_servers",
          "web_search",
        ],
        "eventTools": {
          "servers": [
            {
              "events": [
                "flight.delayed",
              ],
              "name": "Server",
            },
          ],
        },
        "initialize": {
          "server-1": {
            "capabilities": {
              "elicitation": {
                "form": {},
              },
              "extensions": {
                "io.modelcontextprotocol/ui": {
                  "mimeTypes": [
                    "text/html;profile=mcp-app",
                  ],
                },
              },
              "roots": {
                "listChanged": true,
              },
            },
            "clientCapabilities": {
              "elicitation": {
                "form": {},
              },
              "extensions": {
                "io.modelcontextprotocol/ui": {
                  "mimeTypes": [
                    "text/html;profile=mcp-app",
                  ],
                },
              },
              "roots": {
                "listChanged": true,
              },
            },
            "modernClientCapabilities": undefined,
          },
        },
      }
    `);
  });

  it("a saved client with plugin extensions off drops the OpenAI form claims", async () => {
    m.runtimeConfig = savedClient(false);
    expect(await sendTurn({ hostId: "host-1" })).toMatchInlineSnapshot(`
      {
        "builtInTools": [
          "list_project_servers",
          "web_search",
        ],
        "eventTools": {
          "servers": [
            {
              "events": [
                "flight.delayed",
              ],
              "name": "Server",
            },
          ],
        },
        "initialize": {
          "server-1": {
            "capabilities": {
              "elicitation": {
                "form": {},
              },
              "extensions": {
                "io.modelcontextprotocol/ui": {
                  "mimeTypes": [
                    "text/html;profile=mcp-app",
                  ],
                },
              },
              "roots": {
                "listChanged": true,
              },
            },
            "clientCapabilities": {
              "elicitation": {
                "form": {},
              },
              "extensions": {
                "io.modelcontextprotocol/ui": {
                  "mimeTypes": [
                    "text/html;profile=mcp-app",
                  ],
                },
              },
              "roots": {
                "listChanged": true,
              },
            },
            "modernClientCapabilities": undefined,
          },
        },
      }
    `);
  });

  it("a saved client with plugin extensions on claims no form the turn cannot answer", async () => {
    m.runtimeConfig = savedClient(true);
    expect(await sendTurn({ hostId: "host-1" })).toMatchInlineSnapshot(`
      {
        "builtInTools": [
          "list_project_servers",
          "web_search",
        ],
        "eventTools": {
          "servers": [
            {
              "events": [
                "flight.delayed",
              ],
              "name": "Server",
            },
          ],
        },
        "initialize": {
          "server-1": {
            "capabilities": {
              "elicitation": {
                "form": {},
              },
              "extensions": {
                "io.modelcontextprotocol/ui": {
                  "mimeTypes": [
                    "text/html;profile=mcp-app",
                  ],
                },
              },
              "roots": {
                "listChanged": true,
              },
            },
            "clientCapabilities": {
              "elicitation": {
                "form": {},
              },
              "extensions": {
                "io.modelcontextprotocol/ui": {
                  "mimeTypes": [
                    "text/html;profile=mcp-app",
                  ],
                },
              },
              "roots": {
                "listChanged": true,
              },
            },
            "modernClientCapabilities": undefined,
          },
        },
      }
    `);
  });

  it("an environment turn advertises the saved client's capabilities", async () => {
    m.runtimeConfig = savedClient(false);
    expect(
      await sendTurn({
        executionTarget: { kind: "environment", environmentId: "env-1" },
      }),
    ).toMatchInlineSnapshot(`
      {
        "builtInTools": [
          "list_project_servers",
          "web_search",
        ],
        "eventTools": {
          "servers": [
            {
              "events": [
                "flight.delayed",
              ],
              "name": "Server",
            },
          ],
        },
        "initialize": {
          "server-1": {
            "capabilities": {
              "elicitation": {
                "form": {},
              },
              "extensions": {
                "io.modelcontextprotocol/ui": {},
              },
              "sampling": {},
            },
            "clientCapabilities": {
              "elicitation": {
                "form": {},
              },
              "extensions": {
                "io.modelcontextprotocol/ui": {},
              },
              "sampling": {},
            },
            "modernClientCapabilities": undefined,
          },
        },
      }
    `);
  });

  describe("on the hosted Playground, which answers forms and MRTR rounds itself", () => {
    const handshakes = {
      hostedElicitationVersion: HOSTED_ELICITATION_VERSION,
      hostedMrtrVersion: HOSTED_MRTR_VERSION,
    };
    beforeEach(() => {
      m.hosted = true;
      vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "service-token-with-enough-length");
    });

    it("an ad hoc turn keeps URL mode and offers its modern capabilities", async () => {
      expect(await sendTurn(handshakes)).toMatchInlineSnapshot(`
        {
          "builtInTools": [
            "list_project_servers",
            "web_search",
          ],
          "eventTools": {
            "servers": [
              {
                "events": [
                  "flight.delayed",
                ],
                "name": "Server",
              },
            ],
          },
          "initialize": {
            "server-1": {
              "capabilities": {
                "elicitation": {
                  "form": {},
                  "url": {},
                },
                "extensions": {
                  "io.modelcontextprotocol/ui": {
                    "mimeTypes": [
                      "text/html;profile=mcp-app",
                    ],
                  },
                },
                "roots": {
                  "listChanged": true,
                },
              },
              "clientCapabilities": {
                "elicitation": {
                  "form": {},
                  "url": {},
                },
                "extensions": {
                  "io.modelcontextprotocol/ui": {
                    "mimeTypes": [
                      "text/html;profile=mcp-app",
                    ],
                  },
                },
                "roots": {
                  "listChanged": true,
                },
              },
              "modernClientCapabilities": {
                "elicitation": {
                  "form": {},
                  "url": {},
                },
                "extensions": {
                  "io.modelcontextprotocol/ui": {
                    "mimeTypes": [
                      "text/html;profile=mcp-app",
                    ],
                  },
                },
                "roots": {
                  "listChanged": true,
                },
              },
            },
          },
        }
      `);
    });

    it("a saved client with plugin extensions on keeps URL mode", async () => {
      m.runtimeConfig = savedClient(true);
      expect(await sendTurn({ ...handshakes, hostId: "host-1" }))
        .toMatchInlineSnapshot(`
        {
          "builtInTools": [
            "list_project_servers",
            "web_search",
          ],
          "eventTools": {
            "servers": [
              {
                "events": [
                  "flight.delayed",
                ],
                "name": "Server",
              },
            ],
          },
          "initialize": {
            "server-1": {
              "capabilities": {
                "elicitation": {
                  "form": {},
                  "url": {},
                },
                "extensions": {
                  "io.modelcontextprotocol/ui": {
                    "mimeTypes": [
                      "text/html;profile=mcp-app",
                    ],
                  },
                },
                "roots": {
                  "listChanged": true,
                },
              },
              "clientCapabilities": {
                "elicitation": {
                  "form": {},
                  "url": {},
                },
                "extensions": {
                  "io.modelcontextprotocol/ui": {
                    "mimeTypes": [
                      "text/html;profile=mcp-app",
                    ],
                  },
                },
                "roots": {
                  "listChanged": true,
                },
              },
              "modernClientCapabilities": {
                "elicitation": {
                  "form": {},
                  "url": {},
                },
                "extensions": {
                  "io.modelcontextprotocol/ui": {
                    "mimeTypes": [
                      "text/html;profile=mcp-app",
                    ],
                  },
                },
                "roots": {
                  "listChanged": true,
                },
              },
            },
          },
        }
      `);
    });

    it("a study turn advertises the study's client", async () => {
      m.runtimeConfig = {
        ...savedClient(false),
        scenarioId: "cbx_1",
        accessVersion: 1,
      };
      expect(
        await sendTurn({
          ...handshakes,
          scenarioId: "cbx_1",
          accessVersion: 1,
        }),
      ).toMatchInlineSnapshot(`
        {
          "builtInTools": [
            "web_search",
          ],
          "eventTools": undefined,
          "initialize": {
            "server-1": {
              "capabilities": {
                "elicitation": {
                  "form": {},
                },
                "extensions": {
                  "io.modelcontextprotocol/ui": {},
                },
                "sampling": {},
              },
              "clientCapabilities": {
                "elicitation": {
                  "form": {},
                },
                "extensions": {
                  "io.modelcontextprotocol/ui": {},
                },
                "sampling": {},
              },
              "modernClientCapabilities": {
                "elicitation": {
                  "form": {},
                },
                "extensions": {
                  "io.modelcontextprotocol/ui": {},
                },
                "sampling": {},
              },
            },
          },
        }
      `);
    });
  });

  it("a study turn advertises the study's client and offers no Playground tools", async () => {
    m.runtimeConfig = {
      ...savedClient(false),
      scenarioId: "cbx_1",
      accessVersion: 1,
    };
    expect(
      await sendTurn({
        scenarioId: "cbx_1",
        accessVersion: 1,
        surface: "preview",
      }),
    ).toMatchInlineSnapshot(`
      {
        "builtInTools": [
          "web_search",
        ],
        "eventTools": undefined,
        "initialize": {
          "server-1": {
            "capabilities": {
              "elicitation": {
                "form": {},
              },
              "extensions": {
                "io.modelcontextprotocol/ui": {},
              },
              "sampling": {},
            },
            "clientCapabilities": {
              "elicitation": {
                "form": {},
              },
              "extensions": {
                "io.modelcontextprotocol/ui": {},
              },
              "sampling": {},
            },
            "modernClientCapabilities": undefined,
          },
        },
      }
    `);
  });
});
