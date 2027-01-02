import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { CreditRecovery } from "@mcpjam/sdk/contract";
import {
  describeLaunchFailures,
  NeverRanTag,
  SwarmSessionAttemptFailure,
  SwarmSessionNotRun,
  threadNeverRan,
} from "../swarm-session-not-run";
import type { RunLaunchFailures } from "@/lib/swarm-api";
import { humanizeSwarmAttemptError } from "@/shared/swarm-attempt-error";

/**
 * #5188: a swarm session whose attempt ended without recording a message
 * never ran. These pin the one rule every surface reads, and what each says.
 */

const swarm = { sourceType: "swarm" as const, messageCount: 0 };
const IDENTITY_400 = "Persona turn failed: 400 invalid identity";
const CODE_ONLY_FAILURES = [
  {
    code: "spend_budget_reached",
    guidance: "Ask an owner or admin to raise it.",
  },
  {
    code: "native_harness_trial_exhausted",
    guidance: "Switch to MCPJam Harness or ask an owner to upgrade the plan.",
  },
  {
    code: "persona_approval_unavailable",
    guidance:
      "Swarms can't answer this client's tool approval prompts for your account yet. Turn off Require tool approval for this client, then run the swarm again.",
  },
];

describe("threadNeverRan", () => {
  it("reads a list row's resolved flag first", () => {
    expect(threadNeverRan({ ...swarm, neverRan: true })).toBe(true);
    expect(
      threadNeverRan({ ...swarm, neverRan: false, runAttemptStatus: "failed" }),
    ).toBe(false);
  });

  it("derives it from an ended attempt that recorded nothing", () => {
    expect(threadNeverRan({ ...swarm, runAttemptStatus: "failed" })).toBe(true);
    expect(threadNeverRan({ ...swarm, runAttemptStatus: "rate_limited" })).toBe(
      true,
    );
  });

  it("is false for a session that ran and then failed", () => {
    expect(
      threadNeverRan({ ...swarm, messageCount: 4, runAttemptStatus: "failed" }),
    ).toBe(false);
  });

  it("never claims it without an attempt that ended unsuccessfully", () => {
    for (const status of [
      undefined,
      null,
      "pending",
      "running",
      "succeeded",
    ] as const)
      expect(threadNeverRan({ ...swarm, runAttemptStatus: status })).toBe(
        false,
      );
  });

  it("is false outside swarm sessions", () => {
    expect(
      threadNeverRan({
        sourceType: "scenario",
        messageCount: 0,
        runAttemptStatus: "failed",
      }),
    ).toBe(false);
  });
});

describe("SwarmSessionNotRun", () => {
  it.each(CODE_ONLY_FAILURES)(
    "shows recovery for $code alone",
    ({ code, guidance }) => {
      render(<SwarmSessionNotRun status="failed" errorCode={code} />);
      expect(
        screen.getByTestId("swarm-session-not-run-reason"),
      ).toHaveTextContent(guidance);
    },
  );

  it("says the session never ran and shows the recorded reason", () => {
    render(
      <SwarmSessionNotRun
        status="failed"
        errorCode="session_failed"
        errorMessage={IDENTITY_400}
      />,
    );
    expect(screen.getByTestId("swarm-session-not-run")).toHaveTextContent(
      "This session didn't run",
    );
    expect(screen.getByTestId("swarm-session-not-run")).toHaveTextContent(
      "nothing about the server was tested",
    );
    const reason = screen.getByTestId("swarm-session-not-run-reason");
    expect(reason).toHaveTextContent("Couldn't complete the session");
    expect(reason).not.toHaveTextContent(IDENTITY_400);
    fireEvent.click(
      within(reason).getByRole("button", { name: "Show details" }),
    );
    expect(reason).toHaveTextContent(IDENTITY_400);
  });

  it("titles a session stopped by held credits as a wait, not an empty balance", () => {
    // What the runner stores for a `holds_committed` refusal once its wait
    // budget runs out: the backend's sentence under the generic code.
    render(
      <SwarmSessionNotRun
        status="rate_limited"
        errorCode="user_rate_limit"
        errorMessage="MCPJam model limit reached for the moment: 13 in-flight request(s) hold the remaining credits and release them as they finish. Retry in a few seconds."
      />,
    );
    const reason = screen.getByTestId("swarm-session-not-run-reason");
    expect(reason).toHaveTextContent("Credits temporarily held");
    expect(reason).toHaveTextContent("13 in-flight request(s)");
    expect(reason).not.toHaveTextContent("Out of MCPJam credits");
  });

  it("falls back to the attempt status when no reason was recorded", () => {
    const { rerender } = render(<SwarmSessionNotRun status="rate_limited" />);
    expect(
      screen.getByTestId("swarm-session-not-run-reason"),
    ).toHaveTextContent(
      "A rate limit stopped its attempt before the conversation started.",
    );

    // An unknown code alone humanizes to "failed for an unknown reason",
    // which says less than the status does.
    // Exact, not a substring: the generic default also ends in "No reason was
    // recorded.", so a looser match would pass with the failed sentence gone.
    rerender(<SwarmSessionNotRun status="failed" errorCode="mystery_code" />);
    expect(screen.getByTestId("swarm-session-not-run-reason").textContent).toBe(
      "Its attempt failed before the conversation started. No reason was recorded.",
    );
  });
});

// A saved spend-budget refusal as the attempt row keeps it: the runner's
// humanized sentence, which drops the link, and the structured recovery the
// session detail now carries beside it.
describe("Sessions detail cards with a stored credit recovery", () => {
  const budgetUrl = "https://app.mcpjam.com/organizations/org_paid/budget";
  const recovery: CreditRecovery = {
    version: 1,
    reason: "budget_reached",
    action: "raise_budget",
    actor: "owner_or_admin",
    url: budgetUrl,
  };
  const errorCode = "spend_budget_reached";
  const errorMessage = humanizeSwarmAttemptError(
    `swarm-agent https://x.convex.site/turn failed (429): ${JSON.stringify({
      ok: false,
      code: errorCode,
      error: "This organization's spend budget is reached.",
      refusalReason: "budget_reached",
      recovery,
    })}`,
  ).message;

  it("the not-run card links the step", () => {
    render(
      <SwarmSessionNotRun
        status="rate_limited"
        errorCode={errorCode}
        errorMessage={errorMessage}
        recovery={recovery}
      />,
    );
    const card = screen.getByTestId("swarm-session-not-run-reason");
    fireEvent.click(within(card).getByRole("button", { name: "Show details" }));
    expect(card).toHaveTextContent(budgetUrl);
  });

  it("the not-run card keeps the message without a stored recovery", () => {
    render(
      <SwarmSessionNotRun
        status="rate_limited"
        errorCode={errorCode}
        errorMessage={errorMessage}
      />,
    );
    const reason = screen.getByTestId("swarm-session-not-run-reason");
    expect(reason).toHaveTextContent(/spend budget/i);
    expect(reason).not.toHaveTextContent(budgetUrl);
  });

  it("the attempt-failure card links the step", () => {
    render(
      <SwarmSessionAttemptFailure
        errorCode={errorCode}
        errorMessage={errorMessage}
        recovery={recovery}
      />,
    );
    const card = screen.getByTestId("swarm-session-attempt-failure");
    fireEvent.click(within(card).getByRole("button", { name: "Show details" }));
    expect(card).toHaveTextContent(budgetUrl);
  });

  it("the attempt-failure card keeps the message without a stored recovery", () => {
    render(
      <SwarmSessionAttemptFailure
        errorCode={errorCode}
        errorMessage={errorMessage}
      />,
    );
    const card = screen.getByTestId("swarm-session-attempt-failure");
    expect(card).toHaveTextContent(/spend budget/i);
    expect(card).not.toHaveTextContent(budgetUrl);
  });
});

describe("describeLaunchFailures", () => {
  const run = (
    runId: string,
    sessionsNotRun: number,
    reasons: RunLaunchFailures["reasons"],
  ): RunLaunchFailures => ({
    runId,
    sessionsNotRun,
    sessionsTotal: sessionsNotRun,
    reasons,
  });

  it.each(CODE_ONLY_FAILURES)(
    "summarizes $code alone",
    ({ code, guidance }) => {
      expect(
        describeLaunchFailures([
          run("a", 1, [{ errorCode: code, errorMessage: null, count: 1 }]),
        ]),
      ).toContain(guidance);
    },
  );

  it("is null when no session was refused", () => {
    expect(describeLaunchFailures(undefined)).toBeNull();
    expect(describeLaunchFailures([])).toBeNull();
  });

  it("names the refusal once when it covers every session", () => {
    const reason = describeLaunchFailures([
      run("a", 2, [
        { errorCode: "session_failed", errorMessage: IDENTITY_400, count: 2 },
      ]),
      run("b", 1, [
        { errorCode: "session_failed", errorMessage: IDENTITY_400, count: 1 },
      ]),
    ]);
    expect(reason).toBe("Try running the session again.");
    expect(reason).not.toMatch(/sessions that didn't run/);
  });

  it("says how many it covers when reasons differ", () => {
    const reason = describeLaunchFailures([
      run("a", 3, [
        { errorCode: "session_failed", errorMessage: IDENTITY_400, count: 2 },
        {
          errorCode: "rate_limited",
          errorMessage: "429 Too Many Requests",
          count: 1,
        },
      ]),
    ]);
    expect(reason).toMatch(/Try running the session again\./);
    expect(reason).toMatch(/\(2 of the 3 sessions that didn't run\)$/);
  });

  it("counts reasons that render the same sentence together", () => {
    const reason = describeLaunchFailures([
      run("a", 3, [
        { errorCode: "session_failed", errorMessage: IDENTITY_400, count: 2 },
        {
          errorCode: "execution_failed",
          errorMessage: "Handshake rejected",
          count: 1,
        },
      ]),
    ]);
    expect(reason).toBe("Try running the session again.");
  });

  it("is null when no attempt recorded a usable reason", () => {
    expect(
      describeLaunchFailures([
        run("a", 2, [{ errorCode: null, errorMessage: null, count: 2 }]),
      ]),
    ).toBeNull();
  });

  it("names the saved server and transport error (refused, HTTP 503, timed out)", () => {
    expect(
      describeLaunchFailures([
        run("a", 2, [
          {
            errorCode: "mcp_unreachable",
            errorMessage:
              'Couldn\'t reach MCP server "srv-orders" at connection refused (ECONNREFUSED).',
            serverId: "srv-orders",
            serverName: "orders-server",
            count: 2,
          },
        ]),
      ]),
    ).toBe("orders-server: connection refused.");

    expect(
      describeLaunchFailures([
        run("b", 1, [
          {
            errorCode: "mcp_unreachable",
            errorMessage:
              'Couldn\'t reach MCP server "srv-orders": HTTP 503 Service Unavailable',
            serverId: "srv-orders",
            serverName: "orders-server",
            count: 1,
          },
        ]),
      ]),
    ).toBe("orders-server: returned HTTP 503.");

    expect(
      describeLaunchFailures([
        run("c", 1, [
          {
            errorCode: "mcp_unreachable",
            errorMessage:
              'Couldn\'t reach MCP server "srv-orders": Request timed out',
            serverId: "srv-orders",
            serverName: "orders-server",
            count: 1,
          },
        ]),
      ]),
    ).toBe("orders-server: timed out.");

    expect(
      describeLaunchFailures([
        run("d", 1, [
          {
            errorCode: "mcp_unreachable",
            errorMessage:
              'Couldn\'t reach MCP server "srv-orders": getaddrinfo ENOTFOUND orders.example.com',
            serverId: "srv-orders",
            serverName: "orders-server",
            count: 1,
          },
        ]),
      ]),
    ).toBe("orders-server: server address not found.");
  });

  it("names both servers when two servers fail", () => {
    expect(
      describeLaunchFailures([
        run("a", 2, [
          {
            errorCode: "mcp_unreachable",
            errorMessage:
              'Couldn\'t reach MCP server "srv-a" at connection refused (ECONNREFUSED).',
            serverId: "srv-a",
            serverName: "orders-server",
            count: 1,
          },
          {
            errorCode: "mcp_unreachable",
            errorMessage:
              'Couldn\'t reach MCP server "srv-b" at connection refused (ECONNREFUSED).',
            serverId: "srv-b",
            serverName: "shipping-server",
            count: 1,
          },
        ]),
      ]),
    ).toBe("orders-server and shipping-server: connection refused.");

    expect(
      describeLaunchFailures([
        run("b", 2, [
          {
            errorCode: "mcp_unreachable",
            errorMessage:
              'Couldn\'t reach MCP server "srv-a" at connection refused (ECONNREFUSED).',
            serverId: "srv-a",
            serverName: "orders-server",
            count: 1,
          },
          {
            errorCode: "mcp_unreachable",
            errorMessage:
              'Couldn\'t reach MCP server "srv-b": HTTP 503 Service Unavailable',
            serverId: "srv-b",
            serverName: "shipping-server",
            count: 1,
          },
        ]),
      ]),
    ).toBe(
      "orders-server: connection refused; shipping-server: returned HTTP 503.",
    );
  });

  it("falls back to raw server ID when working against an older backend without serverName", () => {
    expect(
      describeLaunchFailures([
        run("a", 2, [
          {
            errorCode: "mcp_unreachable",
            errorMessage:
              'Couldn\'t reach MCP server "xs8c7mv07818d1fwn4gdbj7v9d8m7dvk" at connection refused (ECONNREFUSED).',
            count: 2,
          },
        ]),
      ]),
    ).toBe("xs8c7mv07818d1fwn4gdbj7v9d8m7dvk: connection refused.");
  });

  it("keeps the most common non-server reason first when mixed with fewer server failures", () => {
    const reason = describeLaunchFailures([
      run("a", 11, [
        {
          errorCode: "insufficient_credits",
          errorMessage: "Insufficient credits to launch session",
          count: 10,
        },
        {
          errorCode: "mcp_unreachable",
          errorMessage:
            'Couldn\'t reach MCP server "srv-orders" at connection refused (ECONNREFUSED).',
          serverId: "srv-orders",
          serverName: "orders-server",
          count: 1,
        },
      ]),
    ]);
    expect(reason).not.toContain("orders-server");
    expect(reason).toMatch(/\(10 of the 11 sessions that didn't run\)$/);
  });

  it("does not misread numbers in 500-599 as HTTP 5xx without HTTP/status prefix", () => {
    expect(
      describeLaunchFailures([
        run("a", 1, [
          {
            errorCode: "mcp_unreachable",
            errorMessage:
              'Couldn\'t reach MCP server "srv-orders": timed out after 500 ms',
            serverId: "srv-orders",
            serverName: "orders-server",
            count: 1,
          },
        ]),
      ]),
    ).toBe("orders-server: timed out.");

    const payload413 = describeLaunchFailures([
      run("b", 1, [
        {
          errorCode: "mcp_unreachable",
          errorMessage:
            'Couldn\'t reach MCP server "srv-orders": HTTP 413 payload exceeds 512-byte limit',
          serverId: "srv-orders",
          serverName: "orders-server",
          count: 1,
        },
      ]),
    ]);
    expect(payload413).not.toContain("HTTP 512");
    expect(payload413).toMatch(/^orders-server:/);

    expect(
      describeLaunchFailures([
        run("c", 1, [
          {
            errorCode: "mcp_unreachable",
            errorMessage:
              'Couldn\'t reach MCP server "srv-orders": HTTP 504 Gateway Timeout',
            serverId: "srv-orders",
            serverName: "orders-server",
            count: 1,
          },
        ]),
      ]),
    ).toBe("orders-server: returned HTTP 504.");

    expect(
      describeLaunchFailures([
        run("d", 1, [
          {
            errorCode: "mcp_unreachable",
            errorMessage:
              'Couldn\'t reach MCP server "srv-orders": Non-200 status code (502)',
            serverId: "srv-orders",
            serverName: "orders-server",
            count: 1,
          },
        ]),
      ]),
    ).toBe("orders-server: returned HTTP 502.");
  });

  it("does not misclassify auth failures or 429 bodies containing 'timed out' as timeouts, and preserves HTTP 404", () => {
    const authTimedOut = describeLaunchFailures([
      run("a", 1, [
        {
          errorCode: "mcp_auth_failed",
          errorMessage:
            'Authentication failed for MCP server "srv-orders": Streamable HTTP error: Error POSTing to endpoint: {"error":"invalid_token","error_description":"Session timed out, sign in again"}',
          serverId: "srv-orders",
          serverName: "orders-server",
          count: 1,
        },
      ]),
    ]);
    expect(authTimedOut).not.toContain("timed out");
    expect(authTimedOut).toMatch(/^orders-server:/);

    expect(
      describeLaunchFailures([
        run("b", 1, [
          {
            errorCode: "mcp_unreachable",
            errorMessage:
              'Couldn\'t reach MCP server "srv-orders": HTTP 429 Too Many Requests: upstream request timed out',
            serverId: "srv-orders",
            serverName: "orders-server",
            count: 1,
          },
        ]),
      ]),
    ).toBe("orders-server: returned HTTP 429.");

    expect(
      describeLaunchFailures([
        run("c", 1, [
          {
            errorCode: "mcp_unreachable",
            errorMessage:
              'MCP server "srv-orders" returned HTTP 404 at https://orders.example.com/mcp',
            serverId: "srv-orders",
            serverName: "orders-server",
            count: 1,
          },
        ]),
      ]),
    ).toBe("orders-server: returned HTTP 404.");

    expect(
      describeLaunchFailures([
        run("d", 1, [
          {
            errorCode: "mcp_unreachable",
            errorMessage:
              'Couldn\'t reach MCP server "srv-orders": Streamable HTTP error: Error POSTing to endpoint (HTTP 500); SSE fallback failed: Non-200 status code (405)',
            serverId: "srv-orders",
            serverName: "orders-server",
            count: 1,
          },
        ]),
      ]),
    ).toBe("orders-server: returned HTTP 500.");

    expect(
      describeLaunchFailures([
        run("e", 1, [
          {
            errorCode: "mcp_unreachable",
            errorMessage:
              'Failed to connect to MCP server "srv-orders" using HTTP transports. Streamable HTTP error: Error POSTing to endpoint: Request timed out. SSE error: SSE error: Non-200 status code (405).',
            serverId: "srv-orders",
            serverName: "orders-server",
            count: 1,
          },
        ]),
      ]),
    ).toBe("orders-server: timed out.");
  });
});

describe("NeverRanTag", () => {
  it("reads as a state, not as a missing preview", () => {
    render(<NeverRanTag />);
    expect(screen.getByTestId("swarm-session-never-ran-tag")).toHaveTextContent(
      "Didn't run",
    );
  });
});
