import { describe, expect, it, vi } from "vitest";
import { SCOPE_STEP_UP_LIVE_TTL_MS } from "../../../shared/scope-step-up";
import { runSignIn, type RunToolResult } from "../run-sign-in";

/** A refused call whose result asks the person to sign in, as ChatGPT reads it. */
const CHALLENGED: RunToolResult = {
  toolCallId: "call-3",
  toolName: "list_orders",
  serverId: "parts",
  result: {
    isError: true,
    content: [{ type: "text", text: "Sign in to see your orders." }],
    _meta: {
      "mcp/www_authenticate": [
        'Bearer error="invalid_token", error_description="Sign in to Parts", scope="orders.read"',
      ],
    },
  },
};

function makeManager(tool: Record<string, unknown> | Error) {
  return {
    listTools: vi.fn(async () => {
      if (tool instanceof Error) throw tool;
      return {
        tools: [
          {
            name: "list_orders",
            inputSchema: { type: "object" as const },
            ...tool,
          },
        ],
      };
    }),
    getServerConfig: vi.fn(() => ({ url: "https://parts.example.com/mcp" })),
  };
}

// A client that prompts for a sign-in a tool result asks for, as ChatGPT does.
const PROMPTS = { mcpProfile: { toolResultAuthChallenge: "prompt" } };
const RUN = { host: PROMPTS, servers: [{ id: "parts", name: "Parts" }] };

describe("runSignIn", () => {
  it("gives the client's sign-in card for a server that asks the person to sign in", async () => {
    const before = Date.now();
    const signIn = await runSignIn(
      CHALLENGED,
      makeManager({
        securitySchemes: [{ type: "oauth2", scopes: ["orders.read"] }],
      }),
      RUN,
    );
    expect(signIn).toMatchObject({
      serverId: "parts",
      requestId: "call-3",
      card: {
        serverName: "Parts",
        serverOrigin: "https://parts.example.com",
        toolName: "list_orders",
        signal: {
          source: "tool_result_meta",
          errorDescription: "Sign in to Parts",
          requiredScope: "orders.read",
        },
        explanation:
          "This host tells the user to sign in, but does not retry the call.",
      },
    });
    // The challenge as sent stays out of the page's view.
    expect(signIn?.card.signal).not.toHaveProperty("raw");
    expect(signIn?.card.expiresAt).toBeGreaterThanOrEqual(
      before + SCOPE_STEP_UP_LIVE_TTL_MS,
    );
  });

  it("asks too when the tool's schemes can't be read, as the chat does", async () => {
    expect(
      await runSignIn(CHALLENGED, makeManager(new Error("down")), RUN),
    ).toMatchObject({
      serverId: "parts",
    });
  });

  it("shows none where the client passes the challenge through, or nothing asked", async () => {
    const manager = makeManager({});
    // A client's default is to treat a tool result's challenge as an error.
    expect(
      await runSignIn(CHALLENGED, manager, { ...RUN, host: {} }),
    ).toBeUndefined();
    expect(
      await runSignIn(CHALLENGED, manager, { ...RUN, host: undefined }),
    ).toBeUndefined();
    // A tool that declares no oauth2 scheme never gets the client's card.
    expect(
      await runSignIn(
        CHALLENGED,
        makeManager({ securitySchemes: [{ type: "noauth" }] }),
        RUN,
      ),
    ).toBeUndefined();
    for (const result of [
      { content: [{ type: "text", text: "Orders: 2" }] },
      { isError: true, content: [{ type: "text", text: "No such order." }] },
      "plain text",
    ]) {
      expect(
        await runSignIn({ ...CHALLENGED, result }, manager, RUN),
      ).toBeUndefined();
    }
  });

  it("names the server by its id where the run lists no name, and bounds what it shows", async () => {
    const signIn = await runSignIn(
      { ...CHALLENGED, toolName: "x".repeat(300) },
      { ...makeManager({}), getServerConfig: vi.fn(() => undefined) },
      { host: PROMPTS, servers: [] },
    );
    expect(signIn?.card).toMatchObject({
      serverName: "parts",
      serverOrigin: "",
    });
    expect(signIn?.card.toolName).toHaveLength(256);
  });
});
