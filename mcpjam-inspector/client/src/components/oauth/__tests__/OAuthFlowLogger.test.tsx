import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { OAuthFlowLogger } from "../OAuthFlowLogger";
import {
  EMPTY_OAUTH_FLOW_STATE,
  type OAuthFlowState,
} from "@mcpjam/sdk/browser";

const copyToClipboard = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/lib/clipboard", () => ({ copyToClipboard }));

// The logger auto-scrolls its guide pane on mount; jsdom has no Element.scrollTo.
beforeAll(() => {
  Element.prototype.scrollTo = vi.fn();
});

const INITIAL_EXCHANGE = {
  step: "request_without_token" as const,
  timestamp: 1,
  duration: 30,
  request: {
    method: "POST",
    url: "https://mcp.example.com",
    headers: { "Content-Type": "application/json" },
    body: { jsonrpc: "2.0", method: "initialize" },
  },
  response: {
    status: 401,
    statusText: "Unauthorized",
    headers: { "www-authenticate": "Bearer" },
    body: "",
  },
};

function renderLogger(state: Partial<OAuthFlowState>) {
  return render(
    <OAuthFlowLogger
      oauthFlowState={{ ...EMPTY_OAUTH_FLOW_STATE, ...state } as OAuthFlowState}
      onClearLogs={vi.fn()}
      onClearHttpHistory={vi.fn()}
      hasProfile
      summary={{
        label: "Test",
        description: "Test target",
        serverUrl: "https://mcp.example.com",
      }}
      actions={{
        onConfigure: vi.fn(),
        onReset: vi.fn(),
        onContinue: vi.fn(),
        continueLabel: "Continue",
      }}
    />
  );
}

describe("OAuthFlowLogger guide steps", () => {
  it("reveals the full summary when a step is expanded", async () => {
    const user = userEvent.setup();
    renderLogger({
      currentStep: "received_resource_metadata",
      infoLogs: [
        {
          id: "request-resource-metadata",
          step: "request_resource_metadata",
          label: "Requesting resource metadata",
          data: {},
          timestamp: 1,
          level: "info",
        },
      ],
    });

    const summary = screen.getByText(
      "The client requests RFC9728 resource metadata to learn which authorization server to use."
    );
    const step = screen.getByRole("button", {
      name: /Request Resource Metadata/i,
    });

    expect(step).toHaveAttribute("aria-expanded", "false");
    expect(summary).toHaveClass("line-clamp-2");

    await user.click(step);

    expect(step).toHaveAttribute("aria-expanded", "true");
    expect(summary).not.toHaveClass("line-clamp-2");
  });
});

describe("OAuthFlowLogger request/response card split", () => {
  it("splits a reached 401 exchange onto the received_401_unauthorized card", async () => {
    const user = userEvent.setup();
    renderLogger({
      currentStep: "received_401_unauthorized",
      httpHistory: [INITIAL_EXCHANGE],
    });

    // The received card (current step) auto-expands; open the request card too.
    await user.click(
      screen.getByRole("button", { name: /Initial MCP Request/i })
    );

    // Request card shows the request half with the deferred-response hint.
    expect(screen.getByText("response → next step")).toBeInTheDocument();
    // The status renders exactly once — on the received card's response item.
    expect(screen.getAllByText("401")).toHaveLength(1);
    // Both halves carry the method/url context line.
    expect(screen.getAllByText("POST")).toHaveLength(2);
  });

  it("parks a failed token response on the received card", async () => {
    const user = userEvent.setup();
    renderLogger({
      currentStep: "token_request",
      error: "Token exchange failed: invalid_grant",
      httpHistory: [
        {
          step: "token_request",
          timestamp: 5,
          duration: 20,
          request: {
            method: "POST",
            url: "https://auth.example.com/token",
            headers: {},
            body: "grant_type=authorization_code",
          },
          response: {
            status: 400,
            statusText: "Bad Request",
            headers: {},
            body: { error: "invalid_grant" },
          },
        },
      ],
    });

    // Parked at the request step: the request card has only the request, while
    // the completed response is available on the next card.
    expect(screen.getByText("response → next step")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Tokens Received/i }));
    expect(screen.getAllByText("400")).toHaveLength(1);
    expect(screen.getAllByText("POST")).toHaveLength(2);
  });

  it("keeps the Raw tab as the full chronological wire log", async () => {
    const user = userEvent.setup();
    renderLogger({
      currentStep: "received_401_unauthorized",
      httpHistory: [INITIAL_EXCHANGE],
    });

    await user.click(screen.getByRole("tab", { name: "Raw" }));

    // Raw keeps chronological detail, but still labels the request and its
    // response as separate debugger steps.
    expect(screen.getByText("response → next step")).toBeInTheDocument();
    expect(screen.getAllByText("request_without_token")).toHaveLength(1);
    expect(screen.getAllByText("received_401_unauthorized")).toHaveLength(1);
    // Status appears on the response item, not the request item.
    expect(screen.getAllByText(/401/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("POST").length).toBeGreaterThanOrEqual(1);
  });

  it("copies only the selected step from the Guide view", async () => {
    const user = userEvent.setup();
    copyToClipboard.mockClear();
    renderLogger({
      currentStep: "received_401_unauthorized",
      httpHistory: [INITIAL_EXCHANGE],
    });

    await user.click(screen.getAllByRole("button", { name: "Copy step" })[0]);

    expect(copyToClipboard).toHaveBeenCalledTimes(1);
    const copied = copyToClipboard.mock.calls[0][0];
    expect(copied).toContain("Initial MCP Request");
    expect(copied).not.toContain("401 Unauthorized");
    expect(screen.getByRole("button", { name: "Copied!" })).toBeInTheDocument();
  });

  it("copies only the selected step from the Raw view", async () => {
    const user = userEvent.setup();
    copyToClipboard.mockClear();
    renderLogger({
      currentStep: "received_401_unauthorized",
      httpHistory: [INITIAL_EXCHANGE],
    });

    await user.click(screen.getByRole("tab", { name: "Raw" }));
    await user.click(screen.getAllByRole("button", { name: "Copy step" })[0]);

    expect(copyToClipboard).toHaveBeenCalledTimes(1);
    const copied = copyToClipboard.mock.calls[0][0];
    expect(copied).toContain("request_without_token");
    expect(copied).toContain(
      "Response: recorded under [received_401_unauthorized]"
    );
    expect(copied).not.toContain("401 Unauthorized");
  });
});

describe("OAuthFlowLogger resource warnings", () => {
  const httpOnly = {
    id: "resource-http-scheme",
    step: "received_resource_metadata" as const,
    label: "Resource uses http",
    data: {},
    timestamp: 1,
    level: "warning" as const,
  };
  const mismatch = {
    id: "resource-identifier-mismatch",
    step: "received_resource_metadata" as const,
    label: "Resource identifier mismatch",
    data: {},
    timestamp: 2,
    level: "warning" as const,
  };

  it("draws no row for an http-only resource but keeps other mismatches", async () => {
    const user = userEvent.setup();
    renderLogger({
      currentStep: "received_resource_metadata",
      infoLogs: [httpOnly, mismatch],
    });

    await user.click(screen.getByRole("tab", { name: "Raw" }));

    expect(screen.queryByText("Resource uses http")).not.toBeInTheDocument();
    expect(
      screen.getByText("Resource identifier mismatch")
    ).toBeInTheDocument();
  });
});

describe("OAuthFlowLogger step range selection", () => {
  const RANGE_STEPS = [
    "request_without_token",
    "received_401_unauthorized",
    "request_resource_metadata",
    "received_resource_metadata",
  ] as const;

  function renderRangeLogger() {
    return renderLogger({
      currentStep: "received_resource_metadata",
      infoLogs: RANGE_STEPS.map((step, index) => ({
        id: step,
        step,
        label: `Log for ${step}`,
        data: { access_token: "range-test-secret" },
        timestamp: index,
        level: "info" as const,
      })),
    });
  }

  const stepCheckboxes = () =>
    screen.getAllByRole("checkbox", { name: /^Select step / });

  it("copies a shift-clicked range from the Guide view in flow order", async () => {
    const user = userEvent.setup();
    copyToClipboard.mockClear();
    renderRangeLogger();

    await user.click(screen.getByRole("button", { name: "Select steps" }));
    expect(stepCheckboxes()).toHaveLength(4);
    expect(stepCheckboxes()[0]).toHaveAccessibleName(/^Select step 1\. /);

    // Click the fourth step, then shift-click back to the second.
    await user.click(stepCheckboxes()[3]);
    await user.keyboard("{Shift>}");
    await user.click(stepCheckboxes()[1]);
    await user.keyboard("{/Shift}");

    expect(
      stepCheckboxes().map((box) => box.getAttribute("aria-checked")),
    ).toEqual(["false", "true", "true", "true"]);

    await user.click(screen.getByRole("button", { name: "Copy 3 steps" }));

    expect(copyToClipboard).toHaveBeenCalledTimes(1);
    const copied = copyToClipboard.mock.calls[0][0];
    const positions = RANGE_STEPS.slice(1).map((step) =>
      copied.indexOf(`Log for ${step}`),
    );
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(copied).not.toContain("Log for request_without_token");
    expect(copied).toContain("[REDACTED]");
    expect(copied).not.toContain("range-test-secret");
  });

  it("keeps the step title in the second header cell in both modes", async () => {
    const user = userEvent.setup();
    renderRangeLogger();

    // Below md the header is a two-column grid: indicators, then step info.
    const expectTitleBesideIndicators = (header: HTMLElement) => {
      const [indicators, info] = Array.from(header.children);
      expect(header.children).toHaveLength(3);
      expect(indicators.querySelector("svg")).not.toBeNull();
      expect(info).toHaveTextContent(/^1\. /);
      return indicators;
    };

    const header = screen.getByRole("button", { name: /^1\. / });
    expect(
      expectTitleBesideIndicators(header).querySelector('[role="checkbox"]'),
    ).toBeNull();

    await user.click(screen.getByRole("button", { name: "Select steps" }));
    expect(
      expectTitleBesideIndicators(stepCheckboxes()[0]).querySelector(
        '[role="checkbox"]',
      ),
    ).not.toBeNull();
  });

  it("leaves select mode when switching to the Raw view", async () => {
    const user = userEvent.setup();
    renderRangeLogger();

    await user.click(screen.getByRole("button", { name: "Select steps" }));
    await user.click(stepCheckboxes()[0]);
    await user.click(screen.getByRole("tab", { name: "Raw" }));

    expect(
      screen.getByRole("button", { name: "Copy all" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Select steps" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("1 selected")).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Guide" }));
    await user.click(screen.getByRole("button", { name: "Select steps" }));
    expect(screen.getByText("0 selected")).toBeInTheDocument();
  });
});
