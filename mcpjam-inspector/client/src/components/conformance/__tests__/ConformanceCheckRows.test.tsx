import { describe, it, expect } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { MCPCheckResult, MCPTasksCheckResult, OAuthConformanceStepResult } from "@mcpjam/sdk";
import { CatalogRow, CheckRow, OAuthStepRow } from "../ConformanceCheckRows";
import { ConformanceSourceVersion } from "../conformance-source-version";

function check(overrides: Partial<MCPCheckResult>): MCPCheckResult {
  return {
    id: "server-initialize",
    category: "core",
    title: "Server Initialize",
    description: "Server responds to initialize and reports capabilities.",
    status: "passed",
    durationMs: 420,
    ...overrides,
  };
}

describe("CheckRow", () => {
  it("keeps debugging data behind More details and labels the requests clearly", () => {
    const probes = [
      { method: "tasks/get", outcome: "rejected", code: -32021 },
      { method: "tasks/update", outcome: "rejected", code: -32021 },
      { method: "subscriptions/listen", outcome: "answered" },
      { method: "tasks/cancel", outcome: "rejected", code: -32021 },
    ];
    const error = "subscriptions/listen was answered instead of rejected";
    render(
      <CheckRow
        check={check({
          status: "failed",
          error: { message: error },
          details: { taskId: "task-123", probes },
        })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Server Initialize/ }));

    const toggle = screen.getByRole("button", { name: "More details" });
    const taskId = screen.getByText("task-123");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(taskId.closest("[inert]")).not.toBeNull();
    expect(screen.getByText(error).closest("[inert]")).toBeNull();
    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(
      document.getElementById(toggle.getAttribute("aria-controls")!),
    ).toContainElement(taskId);
    expect(taskId.closest("[inert]")).toBeNull();
    expect(screen.getByText("Task ID:")).toBeInTheDocument();
    expect(screen.getByText("Requests tested:")).toBeInTheDocument();
    expect(screen.queryByText("Probes:")).toBeNull();
    expect(screen.getByText("Requests tested:").nextElementSibling?.textContent).toBe(
      JSON.stringify(probes, null, 2),
    );

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(taskId.closest("[inert]")).not.toBeNull();
    expect(screen.getByText(error).closest("[inert]")).toBeNull();
  });

  it.each([undefined, {}, { missingInput: "tasksProbe" }])(
    "omits More details when there is no debugging data (%j)",
    (details) => {
      render(<CheckRow check={check({ details })} />);
      fireEvent.click(screen.getByRole("button", { name: /^Server Initialize/ }));
      expect(screen.queryByRole("button", { name: "More details" })).toBeNull();
    },
  );

  it.each([true, false])(
    "shows a gray Not run row for missing input (marked: %s)",
    (marked) => {
      const message =
        "no probe tool could be selected automatically: tools are chosen by `execution.taskSupport`";
      const taskCheck: MCPTasksCheckResult = {
        id: "tasks-result-type-discipline",
        category: "creation",
        title: "Result Type Discipline",
        description: "Checks the task creation result.",
        status: "skipped",
        skipReason: "could-not-run",
        durationMs: 0,
        error: { message },
        details: marked ? { missingInput: "tasksProbe" } : undefined,
      };
      render(<CheckRow check={taskCheck} />);
      expect(screen.getByText("Not run")).toHaveAttribute(
        "title",
        "This check needs a setup change before it can run.",
      );
      expect(screen.queryByText(message)).toBeNull();
      expect(
        screen.getAllByText(
          "Select a tool that creates a task in setup, then run again.",
        ).length,
      ).toBeGreaterThan(0);
      const icon = screen.getByRole("button").querySelector("span > span");
      expect(icon).toHaveClass("bg-muted", "text-muted-foreground");
      expect(icon).not.toHaveTextContent("!");
      fireEvent.click(screen.getByRole("button"));
      expect(screen.queryByText(message)).toBeNull();
    },
  );

  it("says the failed x-mcp-header check's tool count includes invalid tools", () => {
    render(
      <CheckRow
        check={check({
          status: "failed",
          error: {
            message: "1 tool(s) carry invalid x-mcp-header declarations",
          },
          details: { toolCountIncludingInvalid: 8 },
        })}
      />,
    );

    expect(
      screen.getByText("Tool count (incl. invalid x-mcp-header tools):"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Tool count including invalid:")).toBeNull();
  });

  it("shows how long a check that ran took", () => {
    render(<CheckRow check={check({})} />);
    expect(screen.getByText("420ms")).toBeInTheDocument();
  });

  it("leaves the duration off a skipped check", () => {
    render(
      <CheckRow
        check={check({
          status: "skipped",
          skipReason: "not-applicable",
          durationMs: 0,
        })}
      />,
    );
    expect(screen.queryByText("0ms")).not.toBeInTheDocument();
  });

  it("tags a timed-out check and shows why it could not run", () => {
    render(
      <CheckRow
        check={check({
          status: "skipped",
          skipReason: "could-not-run",
          durationMs: 0,
          error: { message: "The server did not answer within 15 seconds." },
          details: { timedOut: true, timeoutMs: 15_000 },
        })}
      />,
    );
    expect(screen.getByText("Timed out")).toBeInTheDocument();
    const row = screen.getByRole("button", { name: /Server Initialize/ });
    const reason = "The server did not answer within 15 seconds.";
    expect(within(row).queryByText(reason)).toBeNull();
    fireEvent.click(row);
    expect(screen.getByText(reason).closest("[inert]")).toBeNull();
  });

  it.each([
    [{ status: "passed" }, /Server Initialize, passed/],
    [{ status: "failed" }, /Server Initialize, failed/],
    [
      { status: "skipped", skipReason: "could-not-run" },
      /Server Initialize, could not run/,
    ],
    [
      { status: "skipped", skipReason: "not-applicable" },
      /Server Initialize, not applicable/,
    ],
  ] as const)("names the result for screen readers (%j)", (fields, name) => {
    render(<CheckRow check={check(fields)} />);
    expect(screen.getByRole("button")).toHaveAccessibleName(name);
  });

  it("leaves the timeout tag off a check that ran", () => {
    render(<CheckRow check={check({})} />);
    expect(screen.queryByText("Timed out")).not.toBeInTheDocument();
  });
});

function step(
  overrides: Partial<OAuthConformanceStepResult>,
): OAuthConformanceStepResult {
  return {
    step: "token_request",
    title: "Token request",
    summary: "Exchange the code for a token.",
    status: "passed",
    durationMs: 310,
    logs: [],
    httpAttempts: [],
    ...overrides,
  };
}

describe("OAuthStepRow", () => {
  it("shows how long a step that ran took", () => {
    render(<OAuthStepRow step={step({})} />);
    expect(screen.getByText("310ms")).toBeInTheDocument();
  });

  it("leaves the duration off a skipped step", () => {
    render(
      <OAuthStepRow
        step={step({
          status: "skipped",
          skipReason: "not-applicable",
          durationMs: 0,
        })}
      />,
    );
    expect(screen.queryByText("0ms")).not.toBeInTheDocument();
  });

  it("names a failed step's result for screen readers", () => {
    render(<OAuthStepRow step={step({ status: "failed" })} />);
    expect(screen.getByRole("button")).toHaveAccessibleName(
      /Token request, failed/,
    );
  });

  it("shows a failed step's text details when expanded", () => {
    render(
      <OAuthStepRow
        step={step({
          status: "failed",
          error: {
            message: "The authorization server rejected this run's OAuth client credentials.",
            details:
              "Provider code: invalid_client\nEndpoint: https://auth.example/token",
          },
        })}
      />,
    );
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByText("Details")).toBeInTheDocument();
    expect(screen.getByText(/Provider code: invalid_client/)).toBeInTheDocument();
  });
});

describe.each(["check", "OAuth step"] as const)("%s expansion", (kind) => {
  it("shows only the title when shut, then the explanation and error when open", () => {
    const explanation = "Explain the requirement before the failure.";
    const message = "The server did not meet the requirement.";
    render(
      kind === "check" ? (
        <CheckRow
          check={check({
            description: explanation,
            status: "failed",
            error: { message },
          })}
        />
      ) : (
        <OAuthStepRow
          step={step({
            summary: explanation,
            status: "failed",
            error: { message },
          })}
        />
      ),
    );
    const button = screen.getByRole("button");
    const description = screen.getByText(explanation);
    expect(description.closest("[inert]")).not.toBeNull();
    expect(within(button).queryByText(message)).toBeNull();
    expect(screen.getByText(message).closest("[inert]")).not.toBeNull();

    fireEvent.click(button);

    expect(description.closest("[inert]")).toBeNull();
    expect(button).not.toHaveAccessibleName(/Explain the requirement/);
    expect(button).not.toHaveAccessibleName(/The server did not meet/);
    const error = screen.getByText(message);
    expect(error.closest("button")).toBeNull();
    expect(
      description.compareDocumentPosition(error) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    fireEvent.click(button);

    expect(screen.getByText(explanation)).toBe(description);
    expect(description.closest("[inert]")).not.toBeNull();
    expect(error.closest("[inert]")).not.toBeNull();
    expect(within(button).queryByText(message)).toBeNull();
  });
});

describe("CatalogRow", () => {
  it("shades a check that does not apply but keeps its checkbox working", () => {
    const changes: boolean[] = [];
    render(
      <CatalogRow
        entry={{ id: "c", title: "Some Check", description: "What it does." }}
        selected
        onSelectedChange={(value) => changes.push(value)}
        notApplicable="Nothing to check here."
      />,
    );
    const box = screen.getByRole("checkbox", { name: "Run Some Check" });
    expect(box.closest("label")!.parentElement).toHaveClass("opacity-50");
    fireEvent.click(box);
    expect(changes).toEqual([false]);
  });

  it("lets keyboard users reach the reason even without a description", async () => {
    render(
      <CatalogRow
        entry={{ id: "c", title: "Some Check" }}
        selected
        notApplicable="Nothing to check here."
      />,
    );
    const title = screen.getByRole("button", { name: /Some Check/ });
    expect(title).toBeEnabled();
    fireEvent.focus(title);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "Nothing to check here.",
    );
    expect(title).toHaveAttribute("aria-describedby");
  });

  it("does not shade a check that applies", () => {
    render(<CatalogRow entry={{ id: "c", title: "Some Check" }} selected />);
    const box = screen.getByRole("checkbox", { name: "Run Some Check" });
    expect(box.closest("label")!.parentElement).not.toHaveClass("opacity-50");
  });

  it("starts closed, with its field hidden but kept, until the row opens", () => {
    const calls: boolean[] = [];
    render(
      <CatalogRow
        entry={{ id: "c", title: "Some Check", description: "What it does." }}
        selected
      >
        {(opened) => {
          calls.push(opened);
          return <input aria-label="Tool for Some Check" />;
        }}
      </CatalogRow>,
    );
    const field = screen.getByLabelText("Tool for Some Check");
    // Mounted, so a draft survives, but out of sight and out of reach.
    expect(field.closest("[inert]")).not.toBeNull();
    expect(calls.at(-1)).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: /Some Check/ }));
    expect(screen.getByLabelText("Tool for Some Check")).toBe(field);
    expect(field.closest("[inert]")).toBeNull();
    expect(calls.at(-1)).toBe(true);
  });

  it("opens to show its field even without a description", () => {
    render(
      <CatalogRow entry={{ id: "c", title: "Some Check" }} selected>
        <input aria-label="Tool for Some Check" />
      </CatalogRow>,
    );
    const title = screen.getByRole("button", { name: /Some Check/ });
    expect(title).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(title);
    expect(title).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByLabelText("Tool for Some Check").closest("[inert]"),
    ).toBeNull();
  });
});

describe("spec source link", () => {
  const LEGACY_INITIALIZE =
    "https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle#initialization";
  const LEGACY_TOOLS_LIST =
    "https://modelcontextprotocol.io/specification/2025-11-25/server/tools#listing-tools";
  const MODERN_TOOLS_LIST =
    "https://modelcontextprotocol.io/specification/2026-07-28/server/tools#listing-tools";

  it("links a check to its spec section in a new tab, outside the row button", () => {
    render(
      <ConformanceSourceVersion version="2025-06-18">
        <CheckRow check={check({})} />
      </ConformanceSourceVersion>,
    );
    const link = screen.getByRole("link", {
      name: /Source for Server Initialize in the specification/,
    });
    expect(link).toHaveAttribute("href", LEGACY_INITIALIZE);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link.closest("button")).toBeNull();
  });

  it("follows the revision the run negotiated", () => {
    const { rerender } = render(
      <ConformanceSourceVersion version="2025-11-25">
        <CheckRow check={check({ id: "tools-list", title: "Tools List" })} />
      </ConformanceSourceVersion>,
    );
    expect(screen.getByRole("link")).toHaveAttribute("href", LEGACY_TOOLS_LIST);
    rerender(
      <ConformanceSourceVersion version="2026-07-28">
        <CheckRow check={check({ id: "tools-list", title: "Tools List" })} />
      </ConformanceSourceVersion>,
    );
    expect(screen.getByRole("link")).toHaveAttribute("href", MODERN_TOOLS_LIST);
  });

  it("links the current revision when the run saved no version", () => {
    render(
      <CheckRow check={check({ id: "tools-list", title: "Tools List" })} />,
    );
    expect(screen.getByRole("link")).toHaveAttribute("href", MODERN_TOOLS_LIST);
  });

  it("does not open or close the row when the link is clicked", () => {
    render(<CheckRow check={check({})} />);
    const button = screen.getByRole("button", { name: /^Server Initialize/ });
    fireEvent.click(screen.getByRole("link"));
    expect(button).toHaveAttribute("aria-expanded", "false");
  });

  it("still opens the row from its chevron", () => {
    const { container } = render(<CheckRow check={check({})} />);
    const button = screen.getByRole("button", { name: /^Server Initialize/ });
    const chevron = container.querySelector("svg.lucide-chevron-right");
    fireEvent.click(chevron!.parentElement!);
    expect(button).toHaveAttribute("aria-expanded", "true");
  });

  it("shows no link for a check without a source", () => {
    render(<CheckRow check={check({ id: "not-a-known-check" })} />);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("links an OAuth check, but not a flow step", () => {
    const { rerender } = render(
      <ConformanceSourceVersion version="2025-11-25">
        <OAuthStepRow
          step={step({ step: "oauth_invalid_token", title: "Invalid token" })}
        />
      </ConformanceSourceVersion>,
    );
    expect(screen.getByRole("link")).toHaveAttribute(
      "href",
      "https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization#token-handling",
    );
    rerender(
      <ConformanceSourceVersion version="2025-11-25">
        <OAuthStepRow step={step({})} />
      </ConformanceSourceVersion>,
    );
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("links a catalog entry from its open description", () => {
    render(
      <CatalogRow
        entry={{
          id: "server-initialize",
          title: "Server Initialize",
          description: "Server responds to initialize.",
        }}
      />,
    );
    const link = screen.getByRole("link", { hidden: true });
    expect(link.closest("[inert]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Server Initialize/ }));
    expect(screen.getByRole("link")).toHaveAttribute("href", LEGACY_INITIALIZE);
  });

  it("links a catalog entry in the revision of the list it sits in", () => {
    const entry = {
      id: "tools-list",
      title: "Tools List",
      description: "Server lists its tools.",
    };
    const href = () =>
      screen.getByRole("link", { hidden: true }).getAttribute("href");
    const { rerender } = render(
      <ConformanceSourceVersion version="2025-11-25">
        <CatalogRow entry={entry} />
      </ConformanceSourceVersion>,
    );
    expect(href()).toBe(LEGACY_TOOLS_LIST);

    rerender(
      <ConformanceSourceVersion version="2026-07-28">
        <CatalogRow entry={entry} />
      </ConformanceSourceVersion>,
    );
    expect(href()).toBe(MODERN_TOOLS_LIST);

    // No revision known yet (an "auto" list): the current one.
    rerender(<CatalogRow entry={entry} />);
    expect(href()).toBe(MODERN_TOOLS_LIST);
  });
});
