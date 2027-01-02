import { afterEach, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { readJsonRpcBody, requestId } from "../support/json-rpc-fixture.js";
import {
  MCPConformanceTest,
  type MCPCheckId,
  type MCPCheckResult,
  type MCPConformanceFixtures,
} from "../../src/mcp-conformance/index.js";
import { normalizeMCPConformanceConfig } from "../../src/mcp-conformance/validation.js";
import { connectDriver } from "../driver/harness.js";

const MODERN = "2026-07-28" as const;
const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

const OUTPUT_SCHEMA = {
  type: "object",
  properties: { temperature: { type: "number" } },
  required: ["temperature"],
} as const;

const DRAFT_07_OUTPUT_SCHEMA = {
  $schema: "http://json-schema.org/draft-07/schema#",
  type: "object",
  properties: { city: { type: "string" } },
  required: ["city"],
} as const;

/** A dialect the validator does not support: neither 2020-12 nor draft-07. */
const DRAFT_2019_09 = "https://json-schema.org/draft/2019-09/schema";
const DRAFT_2019_09_OUTPUT_SCHEMA = {
  $schema: DRAFT_2019_09,
  type: "object",
  properties: { region: { type: "string" } },
  required: ["region"],
} as const;

interface FixtureServerOptions {
  /** What `tools/call` returns for `weather`. */
  weatherResult?: Record<string, unknown>;
  /** What `tools/call` returns for `city` (draft-07 output schema). */
  cityResult?: Record<string, unknown>;
  /** What `tools/call` returns for `region` (2019-09 output schema). */
  regionResult?: Record<string, unknown>;
  /** What `prompts/get` returns for the prompt fixture. */
  promptResult?: Record<string, unknown>;
  /** The arguments `prompts/list` declares for `welcome`. */
  welcomeArguments?: Array<{ name: string; required?: boolean }>;
  /** Record the params of every `prompts/get`. */
  promptRequests?: Array<Record<string, unknown>>;
  /** Record every method the server was asked for. */
  calls?: string[];
  /** Refuse every request with 401, like a server behind a login wall. */
  loginRequired?: boolean;
  /** List only `plain`, so no tool declares an `outputSchema`. */
  noOutputSchemas?: boolean;
  /** Hand back the same `nextCursor` on every `tools/list` page. */
  repeatToolsCursor?: boolean;
  /** Declare `resources` and list a resource at each of these URIs. */
  listedResourceUris?: string[];
}

async function serveFixtureServer(options: FixtureServerOptions) {
  const server = http.createServer((req, res) => {
    if (options.loginRequired) {
      res
        .writeHead(401, {
          "Content-Type": "application/json",
          "WWW-Authenticate": 'Bearer realm="mcp"',
        })
        .end(JSON.stringify({ error: "refused" }));
      return;
    }
    void (async () => {
      const parsed = await readJsonRpcBody(req, res);
      if (!parsed) return;
      const id = requestId(parsed);
      const method = parsed.method ?? "";
      options.calls?.push(
        method === "tools/call" || method === "prompts/get"
          ? `${method}:${String(parsed.params?.name ?? "")}`
          : method
      );
      const ok = (result: Record<string, unknown>) =>
        res.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            result: {
              resultType: "complete",
              ttlMs: 0,
              cacheScope: "public",
              ...result,
            },
          })
        );

      if (method === "resources/list" && options.listedResourceUris) {
        return ok({
          resources: options.listedResourceUris.map((uri, index) => ({
            uri,
            name: `resource-${index}`,
          })),
        });
      }

      switch (method) {
        case "server/discover":
          return ok({
            supportedVersions: [MODERN],
            capabilities: {
              tools: {},
              prompts: {},
              ...(options.listedResourceUris ? { resources: {} } : {}),
            },
          });
        case "tools/list":
          return ok({
            tools: [
              ...(options.noOutputSchemas
                ? []
                : [
                    {
                      name: "weather",
                      inputSchema: { type: "object", properties: {} },
                      outputSchema: OUTPUT_SCHEMA,
                    },
                    {
                      name: "city",
                      inputSchema: { type: "object", properties: {} },
                      outputSchema: DRAFT_07_OUTPUT_SCHEMA,
                    },
                    {
                      name: "region",
                      inputSchema: { type: "object", properties: {} },
                      outputSchema: DRAFT_2019_09_OUTPUT_SCHEMA,
                    },
                  ]),
              {
                name: "plain",
                inputSchema: { type: "object", properties: {} },
              },
            ],
            ...(options.repeatToolsCursor ? { nextCursor: "again" } : {}),
          });
        case "prompts/list":
          return ok({
            prompts: [
              {
                name: "welcome",
                ...(options.welcomeArguments
                  ? { arguments: options.welcomeArguments }
                  : {}),
              },
            ],
          });
        case "prompts/get":
          options.promptRequests?.push(parsed.params ?? {});
          return ok(
            options.promptResult ?? {
              messages: [
                { role: "user", content: { type: "text", text: "welcome" } },
              ],
            }
          );
        case "tools/call": {
          const name = parsed.params?.name;
          if (name === "weather") {
            return ok(
              options.weatherResult ?? {
                content: [{ type: "text", text: "12" }],
                structuredContent: { temperature: 12 },
              }
            );
          }
          if (name === "city") {
            return ok(
              options.cityResult ?? {
                content: [{ type: "text", text: "Lisbon" }],
                structuredContent: { city: "Lisbon" },
              }
            );
          }
          if (name === "region") {
            return ok(
              options.regionResult ?? {
                content: [{ type: "text", text: "us-west1" }],
                structuredContent: { region: "us-west1" },
              }
            );
          }
          return ok({ content: [{ type: "text", text: "ok" }] });
        }
        default:
          return res.writeHead(404, { "Content-Type": "application/json" }).end(
            JSON.stringify({
              jsonrpc: "2.0",
              id,
              error: { code: -32601, message: `Method not found: ${method}` },
            })
          );
      }
    })();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        // `close` only stops new connections; the conformance client leaves
        // keep-alive sockets open, and without this the promise never settles.
        server.closeAllConnections();
        server.close(() => resolve());
      })
  );
  return `http://127.0.0.1:${port}/mcp`;
}

async function run(
  serverOptions: FixtureServerOptions,
  fixtures: MCPConformanceFixtures | undefined,
  checkIds: MCPCheckId[]
) {
  const url = await serveFixtureServer(serverOptions);
  return await new MCPConformanceTest({
    serverUrl: url,
    protocolVersion: MODERN,
    checkTimeout: 5_000,
    checkIds,
    ...(fixtures ? { fixtures } : {}),
  }).run();
}

function byId(checks: MCPCheckResult[], id: MCPCheckId): MCPCheckResult {
  const found = checks.find((check) => check.id === id);
  if (!found) throw new Error(`check ${id} not found`);
  return found;
}

const ID: MCPCheckId = "modern-tool-output-schema-conformant";

describe("prompt embedded resource URI check reads the raw prompt reply", () => {
  const CHECK: MCPCheckId = "prompt-embedded-resource-uri-valid";
  const promptResult = (...content: Record<string, unknown>[]) => ({
    messages: content.map((block) => ({ role: "user", content: block })),
  });

  it("fails a resource missing its URI, though the client rejects the reply", async () => {
    const calls: string[] = [];
    const result = await run(
      {
        calls,
        promptResult: promptResult({
          type: "resource",
          resource: { text: "embedded" },
        }),
      },
      { promptGets: [{ promptName: "welcome" }] },
      [CHECK]
    );

    const check = byId(result.checks, CHECK);
    expect(calls).toContain("prompts/get:welcome");
    expect(check).toMatchObject({
      status: "failed",
      details: {
        invalidUris: [
          { promptName: "welcome", messageIndex: 0, problem: "missing" },
        ],
      },
    });
  });

  it.each([
    ["a bad text block", { type: "text" }],
    ["a bad image", { type: "image", data: "Y29udHJvbA==" }],
  ])(
    "can't grade %s with no resource, instead of failing the URI",
    async (_label, block) => {
      const result = await run(
        { promptResult: promptResult(block) },
        { promptGets: [{ promptName: "welcome" }] },
        [CHECK]
      );

      expect(byId(result.checks, CHECK)).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
      });
    }
  );

  it("is a setup gap, without calling the prompt, when a required argument is left out", async () => {
    const calls: string[] = [];
    const result = await run(
      {
        calls,
        welcomeArguments: [{ name: "city", required: true }, { name: "units" }],
      },
      { promptGets: [{ promptName: "welcome" }] },
      [CHECK]
    );

    expect(calls).not.toContain("prompts/get:welcome");
    expect(byId(result.checks, CHECK)).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: {
        missingInput: "promptSelection",
        missingArguments: [{ promptName: "welcome", argumentNames: ["city"] }],
      },
    });
  });

  it("keeps special prompt argument names through the driver, for a pick and a fixture", async () => {
    const promptArguments = JSON.parse(
      '{"__proto__":"proto-value","$locale":"en-US","año":"hola"}'
    );
    const promptRequests: Array<Record<string, unknown>> = [];
    const url = await serveFixtureServer({
      promptRequests,
      promptResult: promptResult({
        type: "resource",
        resource: { uri: "hello://greeting", text: "embedded" },
      }),
    });
    const h = connectDriver();
    try {
      await h.hello();
      const config = {
        serverUrl: url,
        checkTimeout: 5_000,
        checkIds: [CHECK],
        protocolVersion: MODERN,
      };
      const runWith = async (extra: Record<string, unknown>) => {
        const { handle } = (await h.call("MCPConformanceTest.new", {
          config: { ...config, ...extra },
        })) as { handle: string };
        const result = (await h.call("MCPConformanceTest.run", {
          self: { $handle: handle },
        })) as { data: { checks: MCPCheckResult[] } };
        return byId(result.data.checks, CHECK).status;
      };

      expect(
        await runWith({
          promptOverrides: {
            [CHECK]: {
              promptName: "picked-prompt",
              arguments: promptArguments,
            },
          },
        })
      ).toBe("passed");
      expect(
        await runWith({
          fixtures: {
            promptGets: [
              { promptName: "fixture-prompt", arguments: promptArguments },
            ],
          },
        })
      ).toBe("passed");

      expect(promptRequests.map((request) => request.name)).toEqual([
        "picked-prompt",
        "fixture-prompt",
      ]);
      for (const { arguments: forwarded } of promptRequests) {
        if (!forwarded || typeof forwarded !== "object") {
          throw new Error("Expected prompt arguments to be an object");
        }
        expect(Object.keys(forwarded)).toEqual(["__proto__", "$locale", "año"]);
        expect(
          Object.getOwnPropertyDescriptor(forwarded, "__proto__")?.value
        ).toBe("proto-value");
        expect(Object.getPrototypeOf(forwarded)).toBe(Object.prototype);
      }
    } finally {
      h.close();
    }
  });

  it("passes an RFC 3986 URI with a high port", async () => {
    const result = await run(
      {
        promptResult: promptResult({
          type: "resource",
          resource: { uri: "hello://host:99999", text: "embedded" },
        }),
      },
      { promptGets: [{ promptName: "welcome" }] },
      [CHECK]
    );

    expect(byId(result.checks, CHECK)).toMatchObject({
      status: "passed",
      details: { resourceCount: 1, prompts: ["welcome"] },
    });
  });
});

describe("prompt embedded resource text-or-blob check reads the raw prompt reply", () => {
  const CHECK: MCPCheckId = "prompt-embedded-resource-text-or-blob";
  const promptResult = (resource: Record<string, unknown>) => ({
    messages: [
      {
        role: "user",
        content: {
          type: "resource",
          resource: { uri: "hello://greeting", ...resource },
        },
      },
    ],
  });

  it("fails a resource with no text and no blob, though the client rejects the reply", async () => {
    const calls: string[] = [];
    const result = await run(
      { calls, promptResult: promptResult({ mimeType: "text/plain" }) },
      { promptGets: [{ promptName: "welcome" }] },
      [CHECK]
    );

    expect(calls).toContain("prompts/get:welcome");
    expect(byId(result.checks, CHECK)).toMatchObject({
      status: "failed",
      details: {
        invalidResources: [
          { promptName: "welcome", messageIndex: 0, problem: "missing" },
        ],
      },
    });
  });

  it("passes a resource with a valid Base64 blob", async () => {
    const result = await run(
      { promptResult: promptResult({ blob: "SGVsbG8h" }) },
      { promptGets: [{ promptName: "welcome" }] },
      [CHECK]
    );

    expect(byId(result.checks, CHECK)).toMatchObject({
      status: "passed",
      details: { resourceCount: 1, prompts: ["welcome"] },
    });
  });
});

describe("listed resource URI check grades the run's own resources/list", () => {
  const CHECK: MCPCheckId = "resource-uri-valid";

  it("fails a listed URI that isn't a valid URI, through the real client", async () => {
    const calls: string[] = [];
    const result = await run(
      { calls, listedResourceUris: ["hello://greeting", "not a uri"] },
      undefined,
      [CHECK]
    );

    expect(calls).toContain("resources/list");
    expect(byId(result.checks, CHECK)).toMatchObject({
      status: "failed",
      details: { invalidUris: [{ index: 1, uri: "not a uri" }] },
    });
  });
});

describe("prompt embedded resource MIME presence", () => {
  const protocolVersion = MODERN;
  const id: MCPCheckId = "prompt-embedded-resource-mime-type";

  it.each([
    ["P1", { mimeType: "text/plain" }, "passed", undefined],
    ["F1", {}, "failed", undefined],
    // The client rejects a null mimeType, so this fails only from the raw reply.
    ["F2 null", { mimeType: null }, "failed", undefined],
    ["S1", undefined, "skipped", "not-applicable"],
  ] as const)(
    "grades %s from the raw prompts/get reply",
    async (_case, resourceFields, status, skipReason) => {
      const calls: string[] = [];
      const promptRequests: Array<Record<string, unknown>> = [];
      const url = await serveFixtureServer({
        calls,
        promptRequests,
        promptResult: resourceFields && {
          messages: [
            {
              role: "user",
              content: {
                type: "resource",
                resource: {
                  uri: "hello://resource",
                  text: "Hello",
                  ...resourceFields,
                },
              },
            },
          ],
        },
      });
      const result = await new MCPConformanceTest({
        serverUrl: url,
        protocolVersion,
        checkTimeout: 5_000,
        checkIds: [id],
        readinessIds: [],
        __suppressTelemetry: true,
        fixtures: { promptGets: [{ promptName: "legacy-fallback" }] },
        promptOverrides: {
          [id]: { promptName: "hello-prompt", arguments: { name: "Ada" } },
        },
      }).run();
      const check = byId(result.checks, id);

      expect(check.title).toBe("Prompt Embedded Resource MIME Type Present");
      expect(check.status).toBe(status);
      expect(check.skipReason).toBe(skipReason);
      expect(result.outcome).toBe(
        skipReason === "could-not-run"
          ? "incomplete"
          : status === "failed"
            ? "failed"
            : "passed"
      );
      expect(calls).toContain("prompts/get:hello-prompt");
      expect(promptRequests).toMatchObject([
        { name: "hello-prompt", arguments: { name: "Ada" } },
      ]);
      if (status === "failed") {
        expect(check.details).toMatchObject({
          missingMimeType: [{ promptName: "hello-prompt", messageIndex: 0 }],
        });
      }
    }
  );

  it.each([true, false])(
    "distinguishes a login wall from missing selection (login required: %s)",
    async (loginRequired) => {
      const calls: string[] = [];
      const url = await serveFixtureServer({ calls, loginRequired });
      const result = await new MCPConformanceTest({
        serverUrl: url,
        protocolVersion,
        checkTimeout: 5_000,
        checkIds: [id],
        readinessIds: [],
        __suppressTelemetry: true,
      }).run();

      expect(byId(result.checks, id)).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
        details: { missingInput: loginRequired ? "login" : "promptSelection" },
      });
      expect(result.outcome).toBe("incomplete");
      expect(calls).not.toContainEqual(expect.stringMatching(/^prompts\/get/));
    }
  );

  it("grades every embedded resource when using legacy prompt fixtures", async () => {
    const calls: string[] = [];
    const url = await serveFixtureServer({
      calls,
      promptResult: {
        messages: [
          { role: "user", content: { type: "text", text: "Hello" } },
          {
            role: "assistant",
            content: {
              type: "resource",
              resource: {
                uri: "hello://one",
                mimeType: "text/plain",
                text: "Hello",
              },
            },
          },
          {
            role: "assistant",
            content: {
              type: "resource",
              resource: { uri: "hello://two", text: "Hello" },
            },
          },
        ],
      },
    });
    const result = await new MCPConformanceTest({
      serverUrl: url,
      protocolVersion,
      checkIds: [id],
      readinessIds: [],
      __suppressTelemetry: true,
      fixtures: { promptGets: [{ promptName: "legacy-fallback" }] },
    }).run();
    expect(calls).toContain("prompts/get:legacy-fallback");
    expect(byId(result.checks, id)).toMatchObject({
      status: "failed",
      details: {
        missingMimeType: [{ promptName: "legacy-fallback", messageIndex: 2 }],
      },
    });
  });
});

describe("nothing is executed without a fixture", () => {
  it("could not run, and never calls a tool, when a tool declares a schema but no fixture is configured", async () => {
    const calls: string[] = [];
    const result = await run({ calls }, undefined, [ID]);
    const check = byId(result.checks, ID);
    // The MUST binds `weather` and `city`, and nothing graded them: the
    // requirement went unverified, like any probe check without its tool.
    expect([check.status, check.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    // The load-bearing assertion of this whole feature: a default run does not
    // execute anything on the server under test.
    expect(calls.filter((call) => call.startsWith("tools/call"))).toEqual([]);
    // And the skip says what it needs, rather than reading as a server defect.
    expect(check.error?.message).toContain("fixtures.toolCalls");
  });

  it("is not applicable without a fixture when no tool declares a schema", async () => {
    const calls: string[] = [];
    const check = byId(
      (await run({ calls, noOutputSchemas: true }, undefined, [ID])).checks,
      ID
    );
    expect([check.status, check.skipReason]).toEqual([
      "skipped",
      "not-applicable",
    ]);
    expect(calls.filter((call) => call.startsWith("tools/call"))).toEqual([]);
  });

  it("could not run when the tools/list walk did not finish", async () => {
    // A cut-off listing cannot show that no tool declares a schema.
    const check = byId(
      (
        await run(
          { noOutputSchemas: true, repeatToolsCursor: true },
          undefined,
          [ID]
        )
      ).checks,
      ID
    );
    expect([check.status, check.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    expect(check.error?.message).toContain("did not finish");
  });
});

describe("modern-tool-output-schema-conformant", () => {
  it("skips when a fixture is selected and no tool has an outputSchema", async () => {
    const calls: string[] = [];
    const result = await run(
      { calls, noOutputSchemas: true },
      { toolCalls: [{ toolName: "plain" }] },
      [ID]
    );
    expect(byId(result.checks, ID).skipReason).toBe("not-applicable");
    expect(calls).toContain("tools/call:plain");
  });

  it.each([
    { other: [], status: "skipped", skipReason: "not-applicable" },
    {
      other: [{ toolName: "plain" }],
      status: "skipped",
      skipReason: "not-applicable",
    },
    { other: [{ toolName: "city" }], status: "passed", skipReason: undefined },
    {
      other: [{ toolName: "city" }],
      status: "failed",
      skipReason: undefined,
      cityResult: { content: [] },
    },
  ])(
    "grades final results alongside input_required ($status)",
    async ({ other, status, skipReason, cityResult }) => {
      const weatherResult = {
        resultType: "input_required",
        inputRequests: {
          location: {
            method: "elicitation/create",
            params: {
              message: "Which city?",
              requestedSchema: { type: "object", properties: {} },
            },
          },
        },
      };
      const result = await run(
        { weatherResult, cityResult },
        { toolCalls: [{ toolName: "weather" }, ...other] },
        [ID]
      );
      const check = byId(result.checks, ID);
      expect([check.status, check.skipReason]).toEqual([status, skipReason]);
      expect(check.details?.inputRequired).toEqual(["weather"]);
    }
  );

  it("passes structuredContent that conforms to the declared schema", async () => {
    const check = byId(
      (await run({}, { toolCalls: [{ toolName: "weather" }] }, [ID])).checks,
      ID
    );
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
  });

  it("fails structuredContent that violates the declared schema", async () => {
    const check = byId(
      (
        await run(
          {
            weatherResult: {
              content: [{ type: "text", text: "hot" }],
              structuredContent: { temperature: "hot" },
            },
          },
          { toolCalls: [{ toolName: "weather" }] },
          [ID]
        )
      ).checks,
      ID
    );
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("does not conform");
  });

  it("fails a declared outputSchema with no structuredContent at all", async () => {
    const check = byId(
      (
        await run(
          { weatherResult: { content: [{ type: "text", text: "12" }] } },
          { toolCalls: [{ toolName: "weather" }] },
          [ID]
        )
      ).checks,
      ID
    );
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("no structuredContent");
  });

  it("judges a draft-07 output schema under draft-07", async () => {
    // `zod-to-json-schema` stamps draft-07 by default, so rejecting it as
    // "not 2020-12" would fail a large share of real servers.
    const check = byId(
      (await run({}, { toolCalls: [{ toolName: "city" }] }, [ID])).checks,
      ID
    );
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
  });

  it("does not pass a result whose output schema it cannot read", async () => {
    // The validator accepts everything under a dialect it does not support.
    // This result breaks its schema (a number where a string is required), so
    // a pass here would be a broken server reported as fine.
    const check = byId(
      (
        await run(
          {
            regionResult: {
              content: [{ type: "text", text: "7" }],
              structuredContent: { region: 7 },
            },
          },
          { toolCalls: [{ toolName: "region" }] },
          [ID]
        )
      ).checks,
      ID
    );
    // Not a failure either: the spec lets a schema declare another dialect, and
    // nothing here showed the result is wrong. It is setup to change.
    expect([check.status, check.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    expect(check.error?.message).toContain(`"region" (${DRAFT_2019_09})`);
    expect(check.details).toMatchObject({
      missingInput: "toolCallProbe",
      unsupportedDialects: [{ tool: "region", dialect: DRAFT_2019_09 }],
    });
  });

  it("does not pass on a checked tool while another went unchecked", async () => {
    const check = byId(
      (
        await run(
          {},
          { toolCalls: [{ toolName: "weather" }, { toolName: "region" }] },
          [ID]
        )
      ).checks,
      ID
    );
    expect([check.status, check.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    // The tool that was checked still shows as checked.
    expect(check.details).toMatchObject({
      graded: [
        { tool: "weather", schemaBound: true },
        { tool: "region", schemaBound: false },
      ],
    });
  });

  it("still fails a broken result when another tool went unchecked", async () => {
    const check = byId(
      (
        await run(
          {
            weatherResult: {
              content: [{ type: "text", text: "hot" }],
              structuredContent: { temperature: "hot" },
            },
          },
          { toolCalls: [{ toolName: "region" }, { toolName: "weather" }] },
          [ID]
        )
      ).checks,
      ID
    );
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("does not conform");
  });

  it("does not bind the schema to an isError result", async () => {
    // A tool reporting its own failure is a normal outcome the server is
    // entitled to return, and the spec's example of one carries no
    // structuredContent. Grading it would fail servers for correctly saying
    // the weather API was down — so it is NOT a violation. It is also not
    // evidence the requirement holds, so the run reports a skip rather than a
    // pass it did not earn.
    const check = byId(
      (
        await run(
          {
            weatherResult: {
              content: [{ type: "text", text: "API down" }],
              isError: true,
            },
          },
          { toolCalls: [{ toolName: "weather" }] },
          [ID]
        )
      ).checks,
      ID
    );
    expect([check.status, check.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    expect(check.error?.message).toContain("isError");
  });

  it("skips rather than passes when no fixture declares an outputSchema", async () => {
    const check = byId(
      (await run({}, { toolCalls: [{ toolName: "plain" }] }, [ID])).checks,
      ID
    );
    expect([check.status, check.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    expect(check.error?.message).toContain("never exercised");
  });
});

describe("fixtures widen the wire-schema coverage", () => {
  const WIRE: MCPCheckId = "wire-schema-valid";

  it("grades CallToolResult and GetPromptResult only once fixtures supply them", async () => {
    const withoutFixtures = byId(
      (await run({}, undefined, [WIRE, ID])).checks,
      WIRE
    );
    const withFixtures = byId(
      (
        await run(
          {},
          {
            toolCalls: [{ toolName: "weather" }],
            promptGets: [{ promptName: "welcome" }],
          },
          [WIRE, ID]
        )
      ).checks,
      WIRE
    );

    expect(withoutFixtures.status).toBe("passed");
    expect(withFixtures.status).toBe("passed");
    // The point of the feature: strictly more of the wire got graded.
    expect(Number(withFixtures.details?.methodCorrelated)).toBeGreaterThan(
      Number(withoutFixtures.details?.methodCorrelated)
    );
  });

  it("catches a malformed prompts/get result the unfixtured run never sees", async () => {
    // A server whose `prompts/get` result omits the required `messages`. The
    // unfixtured run never calls `prompts/get` at all, so only the fixture
    // lane can reach this defect.
    const broken = http.createServer((req, res) => {
      void (async () => {
        const parsed = await readJsonRpcBody(req, res);
        if (!parsed) return;
        const id = requestId(parsed);
        const base = {
          resultType: "complete",
          ttlMs: 0,
          cacheScope: "public",
        };
        // Everything except `prompts/get` is well-formed, so the failure the
        // test asserts is unambiguously the one it introduced. The readiness
        // lane probes `tools/list` and `resources/read` on every modern run,
        // and those frames reach the same wire record.
        const result =
          parsed.method === "server/discover"
            ? {
                ...base,
                supportedVersions: [MODERN],
                capabilities: { prompts: {}, tools: {}, resources: {} },
              }
            : parsed.method === "prompts/get"
              ? { ...base, description: "no messages member at all" }
              : parsed.method === "tools/list"
                ? { ...base, tools: [] }
                : parsed.method === "resources/read"
                  ? { ...base, contents: [] }
                  : parsed.method === "resources/list"
                    ? { ...base, resources: [] }
                    : { ...base, prompts: [] };
        res
          .writeHead(200, { "Content-Type": "application/json" })
          .end(JSON.stringify({ jsonrpc: "2.0", id, result }));
      })();
    });
    await new Promise<void>((resolve) =>
      broken.listen(0, "127.0.0.1", resolve)
    );
    const { port } = broken.address() as AddressInfo;
    closers.push(
      () =>
        new Promise<void>((resolve) => {
          broken.closeAllConnections();
          broken.close(() => resolve());
        })
    );
    const result = await new MCPConformanceTest({
      serverUrl: `http://127.0.0.1:${port}/mcp`,
      protocolVersion: MODERN,
      checkTimeout: 5_000,
      checkIds: [WIRE],
      fixtures: { promptGets: [{ promptName: "welcome" }] },
    }).run();

    const check = byId(result.checks, WIRE);
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("GetPromptResult");
  });
});

/**
 * The harness must never be the source of a malformed request.
 *
 * `GetPromptRequest.params.arguments` is `Record<string, string>` in every
 * revision's schema. If a bad value reaches the wire, `wire-schema-valid`
 * reports a violation against the SERVER for a request WE built — the single
 * most damaging thing a conformance suite can do.
 */
describe("prompt fixture arguments are validated before they reach the wire", () => {
  const normalize = (args: unknown) =>
    normalizeMCPConformanceConfig({
      serverUrl: "https://example.test/mcp",
      fixtures: {
        promptGets: [{ promptName: "welcome", arguments: args as never }],
      },
    });

  it("accepts an object of string values, and an absent arguments key", () => {
    expect(
      normalize({ name: "Ada" }).fixtures?.promptGets?.[0].arguments
    ).toEqual({ name: "Ada" });
    expect(
      normalize(undefined).fixtures?.promptGets?.[0].arguments
    ).toBeUndefined();
    // An empty object is a legitimate "no arguments"; only the container shape
    // is being judged here.
    expect(normalize({}).fixtures?.promptGets?.[0].arguments).toEqual({});
  });

  // The container cases are the ones a values-only loop lets through, because
  // `Object.entries` COERCES rather than throwing: a string spreads into
  // index/character pairs whose values are all strings, and a number or boolean
  // yields no entries at all. Each of these once passed validation and was
  // forwarded verbatim as `params.arguments`.
  for (const [label, value] of [
    ["a string", "Ada"],
    ["a number", 42],
    ["a boolean", false],
    ["null", null],
    ["an array", ["Ada"]],
    ["an empty array", []],
  ] as const) {
    it(`rejects ${label}`, () => {
      expect(() => normalize(value)).toThrow(/arguments must be an object/);
    });
  }

  it("rejects a non-string value inside a well-shaped object, naming the key", () => {
    expect(() => normalize({ count: 2 })).toThrow(
      /arguments\.count must be a string/
    );
  });
});

describe("tool fixture arguments share the container rule", () => {
  const normalize = (args: unknown) =>
    normalizeMCPConformanceConfig({
      serverUrl: "https://example.test/mcp",
      fixtures: {
        toolCalls: [{ toolName: "echo", arguments: args as never }],
      },
    });

  for (const [label, value] of [
    ["a string", "Ada"],
    ["a number", 42],
    ["a boolean", false],
    ["null", null],
    ["an array", ["Ada"]],
  ] as const) {
    it(`rejects ${label}`, () => {
      expect(() => normalize(value)).toThrow(/arguments must be an object/);
    });
  }

  it("preserves arbitrary JSON VALUES, unlike prompt arguments", () => {
    // `CallToolRequestParams.arguments` is `{"type":"object","additionalProperties":{}}`
    // — the container is constrained, the values are not. Applying the prompt
    // rule here would reject legitimate structured tool input.
    const args = { count: 2, nested: { a: [1, 2] }, flag: true, none: null };
    expect(normalize(args).fixtures?.toolCalls?.[0].arguments).toEqual(args);
  });
});
