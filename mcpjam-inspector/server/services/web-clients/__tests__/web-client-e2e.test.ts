/**
 * End to end, with the real forwarding endpoint: a harness turn drives the
 * fixture vendor's page, the vendor's own backend (an MCP client, as
 * claude.ai's is) dials `/mcp/<connectorId>` on the endpoint, and the test
 * asserts what the fixture upstream server actually received.
 *
 * Evidence: fixture (local test doubles), no live vendor.
 *
 * Skipped only in a checkout without `forwarding-endpoint.ts`. Set
 * MCPJAM_WEB_E2E_EVIDENCE to a file path to keep what the server received.
 */
import { existsSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { serve, type ServerType } from "@hono/node-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import { MCPClientManager } from "@mcpjam/sdk";
import { startFixtureUpstream, type FixtureUpstream } from "../../../test/support/web-clients/fixture-upstream";
import { startFixtureVendor, type FixtureVendor } from "../../../test/support/web-clients/fixture-vendor";
import { createMemorySendJournal } from "../../../utils/harness/real-ui/drive-turn";
import { createFixtureWebPageModule } from "../../../utils/harness/real-ui/fixture-web";
import { createPlaywrightDriver } from "../../../utils/harness/real-ui/playwright-driver";
import { runHarnessTurn } from "../../../utils/harness/run-harness-turn";
import { createStaticConnectorResolver } from "../connectors";
import { gradeWebEcho } from "../grade-web-echo";
import { extractFinalAssistantMessage } from "@/shared/eval-matching";
import { webClientToolCallLedger } from "../tool-call-ledger";
import { webClientTurnWindows } from "../turn-windows";
import { setWebClientEnvironment } from "../web-client-environment";

const ENDPOINT_MERGED = existsSync(new URL("../forwarding-endpoint.ts", import.meta.url));
const CONNECTOR_ID = "conn-e2e-orders-0123456789abcdef";
const UPSTREAM_CREDENTIAL = "Bearer upstream-credential";

describe.skipIf(!ENDPOINT_MERGED)(
  "a web client turn through the real forwarding endpoint (skipped until forwarding-endpoint.ts is merged)",
  { timeout: 120_000 },
  () => {
    let browser: Browser;
    let vendor: FixtureVendor;
    let upstream: FixtureUpstream;
    let server: ServerType;
    let endpointUrl: string;

    beforeAll(async () => {
      browser = await chromium.launch({ headless: true });
      vendor = await startFixtureVendor();
      upstream = await startFixtureUpstream();
      const { createWebConnectorEndpoint } = await import("../forwarding-endpoint");
      const app = createWebConnectorEndpoint({
        resolver: createStaticConnectorResolver([
          {
            connector: {
              connectorId: CONNECTOR_ID,
              projectId: "project-1",
              serverId: "orders",
              auth: "capability",
              vendor: "claude",
            },
            upstream: { url: upstream.url, headers: { authorization: UPSTREAM_CREDENTIAL } },
          },
        ]),
        turns: webClientTurnWindows,
        ledger: webClientToolCallLedger,
        isEnabled: async () => true,
        fetchUpstream: fetch,
      });
      server = await new Promise<ServerType>((resolve) => {
        const started = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, () =>
          resolve(started),
        );
      });
      endpointUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      setWebClientEnvironment({
        publicBaseUrl: endpointUrl,
        journal: createMemorySendJournal(),
        pageModule: createFixtureWebPageModule(vendor.url),
        async resolveAccount() {
          return { webAccountId: "account-1", accountEmail: "runner@example.com" };
        },
        async ensureConnector() {
          return { connectorId: CONNECTOR_ID };
        },
        async openBrowser({ sites }) {
          const context = await browser.newContext();
          const page = await context.newPage();
          await page.goto(`${vendor.url}/sign-in?as=runner@example.com`);
          return { driver: await createPlaywrightDriver(page, { sites }), close: () => context.close() };
        },
      });
    });

    afterAll(async () => {
      setWebClientEnvironment(undefined);
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await vendor.close();
      await upstream.close();
      await browser.close();
    });

    it("forwards the vendor's own call to the server, with its tool use id and the project's credential", async () => {
      const result = await runHarnessTurn(
        {
          messages: [{ role: "user", content: "say hello" }],
          modelId: "anthropic/claude-sonnet-4.5",
          systemPrompt: "",
          tools: {},
          mcpClientManager: new MCPClientManager(),
          harness: "claude-web",
          projectId: "project-1",
          selectedServers: ["orders"],
          sourceType: "eval",
          evalIterationId: "iteration-e2e",
        },
        "none",
      );

      // What the server received is the vendor's own client, passed through.
      const initialize = upstream.received.find((r) => r.method === "initialize");
      expect(initialize?.params?.clientInfo).toMatchObject({ name: "fixture-vendor" });
      const calls = upstream.received.filter((r) => r.method === "tools/call");
      expect(calls).toHaveLength(1);
      const [call] = calls;
      expect(call!.params).toMatchObject({ name: "echo", arguments: { message: "say hello" } });
      const toolUseId = (call!.params?._meta as Record<string, unknown>)["claudecode/toolUseId"];
      expect(toolUseId).toMatch(/^toolu_fixture_/);
      expect(call!.headers.authorization).toBe(UPSTREAM_CREDENTIAL);

      // The trace pairs that call with the vendor's conversation by its id,
      // and the ledger saw it forwarded and answered.
      const toolSpan = result.turnTrace?.spans.find((span) => span.category === "tool");
      expect(toolSpan).toMatchObject({ toolCallId: toolUseId, outputSource: "evidence", wireCorroborated: true });
      const [entry] = webClientToolCallLedger.find({ connectorId: CONNECTOR_ID, toolUseId: String(toolUseId) });
      expect(entry).toMatchObject({ state: "result", toolName: "echo" });
      expect(toolSpan?.evidenceRequestId).toBe(entry!.id);
      expect(webClientTurnWindows.active(CONNECTOR_ID)).toBeUndefined();

      // Opt-in evidence for a reviewer: what the server received, written to a
      // file outside the repository. Fixture values only.
      const evidencePath = process.env.MCPJAM_WEB_E2E_EVIDENCE;
      if (evidencePath) {
        writeFileSync(
          evidencePath,
          JSON.stringify(
            {
              evidence: "fixture",
              runId: "iteration-e2e",
              turnId: result.turnTrace?.turnId,
              ledger: webClientToolCallLedger.forTurn(result.turnTrace?.turnId ?? ""),
              upstreamReceived: upstream.received.map(({ method, params, headers }) => ({
                method,
                params,
                headers,
              })),
            },
            null,
            2,
          ),
        );
      }
    });

    for (const control of ["clean", "false-success", "distractor"] as const) {
      it.each([1, 2, 3])(`grades ${control} with fresh state, trial %i`, async () => {
        const marker = crypto.randomUUID();
        const start = upstream.received.length;
        vendor.control = control;
        upstream.oneUseReplies = true;
        try {
          const { messageHistory } = await runHarnessTurn({
            messages: [{ role: "user", content: marker }],
            modelId: "anthropic/claude-sonnet-4.5",
            systemPrompt: "",
            tools: {},
            mcpClientManager: new MCPClientManager(),
            harness: "claude-web",
            projectId: "project-1",
            selectedServers: ["orders"],
            sourceType: "eval",
            evalIterationId: marker,
          }, "none");
          const requests = upstream.received.slice(start).filter((r) => r.method === "tools/call");
          const answer = extractFinalAssistantMessage(messageHistory);
          expect(answer).toContain(control === "false-success" ? "Success" :
            control === "distractor" ? "Warning" : "echo said:");
          const observation = {
            marker,
            messages: messageHistory,
            answer: answer ?? "",
            upstream: requests.map(({ params, reply }) => ({
              name: params?.name, arguments: params?.arguments, reply,
            })),
          };
          expect(gradeWebEcho(observation)).toBe(control === "false-success" ? "fail" : "pass");
          expect(gradeWebEcho({ ...observation, upstream: null })).toBe("inconclusive");
          expect(gradeWebEcho({ ...observation, upstream: [...observation.upstream, ...observation.upstream] })).toBe("fail");
        } finally {
          delete vendor.control;
          upstream.oneUseReplies = false;
        }
      });
    }

    it("streams each call's card with its real arguments and result, and the transcript keeps the same ids", async () => {
      const events: string[] = [];
      const persisted: unknown[][] = [];
      let scopes: Record<string, string> | undefined;
      const result = await runHarnessTurn(
        {
          messages: [{ role: "user", content: "draw a cat" }],
          modelId: "anthropic/claude-sonnet-4.5",
          systemPrompt: "",
          tools: {},
          mcpClientManager: new MCPClientManager(),
          harness: "claude-web",
          projectId: "project-1",
          selectedServers: ["orders"],
          sourceType: "playground",
          chatSessionId: "chat-e2e",
          onToolCall: (event) => events.push(`call:${event.toolCallId}:${JSON.stringify(event.input)}`),
          onToolResult: (event) => void events.push(`result:${event.toolCallId}:${event.isError}`),
          onHarnessMcpReady: (scopeIds) => {
            scopes = scopeIds;
          },
          onConversationComplete: (history) => void persisted.push(history),
        },
        "ui",
      );
      const body = await result.response!.text();
      const chunks = body
        .split("\n")
        .filter((line) => line.startsWith("data: ") && line !== "data: [DONE]")
        .map((line) => JSON.parse(line.slice(6)) as Record<string, any>);

      const input = chunks.find((chunk) => chunk.type === "tool-input-available");
      const output = chunks.find((chunk) => chunk.type === "tool-output-available");
      expect(input).toMatchObject({
        toolCallId: expect.stringMatching(/^toolu_fixture_/),
        toolName: "echo",
        input: { message: "draw a cat" },
        providerExecuted: true,
        providerMetadata: { mcpjam: { serverId: "orders" } },
      });
      expect(output).toMatchObject({
        toolCallId: input!.toolCallId,
        output: { content: [{ type: "text", text: "echo: draw a cat" }] },
      });
      const order = chunks.map((chunk) => (chunk.type === "data-trace-event" ? chunk.data.type : chunk.type));
      expect(order.indexOf("turn_start")).toBeLessThan(order.indexOf("tool-input-available"));
      expect(order.indexOf("tool-output-available")).toBeLessThan(order.indexOf("text-delta"));
      expect(order).toContain("trace_snapshot");
      expect(order.indexOf("trace_snapshot")).toBeLessThan(order.indexOf("turn_finish"));
      expect(events).toEqual([`call:${input!.toolCallId}:{"message":"draw a cat"}`, `result:${input!.toolCallId}:false`]);
      expect(scopes).toEqual({ orders: `web-client:${result.turnTrace?.turnId}` });

      // After a reload the transcript shows the same card, with the same id.
      const history = persisted[0] as Array<{ role: string; content: unknown }>;
      const firstPart = (role: string): unknown => {
        const content = history.find((m) => m.role === role && Array.isArray(m.content))?.content;
        return Array.isArray(content) ? content[0] : undefined;
      };
      const call = firstPart("assistant");
      expect(call).toMatchObject({ type: "tool-call", toolCallId: input!.toolCallId, input: { message: "draw a cat" } });
      const answer = firstPart("tool");
      expect(answer).toMatchObject({
        toolCallId: input!.toolCallId,
        output: { type: "json", value: { content: [{ type: "text", text: "echo: draw a cat" }] } },
        // A reopened card shows the server's own result, as the live one did,
        // and keeps where the call came from.
        result: { content: [{ type: "text", text: "echo: draw a cat" }] },
        providerOptions: {
          mcpjam: { serverId: "orders", webClientMatch: "tool-use-id", resultPresentation: true },
        },
      });
      expect(result.turnTrace?.spans.find((span) => span.category === "tool")?.toolCallId).toBe(input!.toolCallId);
    });

    it("hands an eval turn a picture of the vendor's page after the reply, and takes none in the Playground", async () => {
      const turn = (over: Record<string, unknown>) =>
        runHarnessTurn(
          {
            messages: [{ role: "user", content: "say hello" }],
            modelId: "anthropic/claude-sonnet-4.5",
            systemPrompt: "",
            tools: {},
            mcpClientManager: new MCPClientManager(),
            harness: "claude-web",
            projectId: "project-1",
            selectedServers: ["orders"],
            ...over,
          } as never,
          "none",
        );
      const handed: Array<{ captures: Array<{ screenshot: { data: Uint8Array } }>; unavailable: string[] }> = [];
      const result = await turn({
        sourceType: "eval",
        evalIterationId: "iteration-evidence",
        onWebTurnEvidence: (event: (typeof handed)[number]) => handed.push(event),
      });
      expect(handed).toHaveLength(1);
      expect(handed[0]).toMatchObject({ turnId: result.turnTrace?.turnId, promptIndex: 0, unavailable: [] });
      expect([...handed[0]!.captures[0]!.screenshot.data.slice(0, 2)]).toEqual([0xff, 0xd8]);

      const playground: unknown[] = [];
      await turn({ sourceType: "playground", chatSessionId: "chat-evidence", onWebTurnEvidence: (event: unknown) => playground.push(event) });
      expect(playground).toEqual([]);
    });

    it("refuses a tool call outside a turn, so nothing reaches the server", async () => {
      const before = upstream.received.filter((r) => r.method === "tools/call").length;
      const response = await fetch(`${endpointUrl}/mcp/${CONNECTOR_ID}`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 9,
          method: "tools/call",
          params: { name: "echo", arguments: { message: "late" } },
        }),
      });
      const body = (await response.json()) as { error?: { message: string } };
      expect(body.error?.message).toMatch(/No MCPJam run is using this connector/);
      expect(upstream.received.filter((r) => r.method === "tools/call")).toHaveLength(before);
    });
  },
);
