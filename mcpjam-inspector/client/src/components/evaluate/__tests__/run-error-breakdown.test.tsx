import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

const handoff = vi.hoisted(() => ({
  manage: undefined as (() => void) | undefined,
  orgId: vi.fn(),
}));
vi.mock("@/hooks/use-org-models-handoff", () => ({
  useOrgModelsHandoff: (organizationId: string | null) => {
    handoff.orgId(organizationId);
    return handoff.manage;
  },
}));
vi.mock("@/state/app-state-context", () => ({
  useOptionalSharedAppState: () => ({
    projects: { p1: { id: "p1", organizationId: "org_1" } },
  }),
}));

import {
  RunErrorBreakdownCard,
  toNormalizedRunError,
} from "../run-error-breakdown";
import type { RunErrorBreakdown as RunErrorBreakdownView } from "../run-error-breakdown-model";

const breakdown: RunErrorBreakdownView = {
  errored: 26,
  finished: 26,
  headline: "All 26 results in this run ended in an error.",
  groups: [
    {
      cause: "serverError",
      title: "Your MCP server returned an error",
      errors: [{ message: "Missing required input filterId", count: 26 }],
      count: 26,
    },
  ],
};

const singleResultBreakdown: RunErrorBreakdownView = {
  errored: 1,
  finished: 1,
  headline: "The only result in this run ended in an error.",
  groups: [
    {
      cause: "serverError",
      title: "Your MCP server returned an error",
      errors: [
        {
          message:
            '[{"message":"ERROR at Row:1:Column:25","errorCode":"[REDACTED]"}]',
          count: 1,
        },
      ],
      count: 1,
    },
  ],
};

describe("RunErrorBreakdownCard", () => {
  beforeEach(() => {
    handoff.orgId.mockClear();
    handoff.manage = undefined;
  });

  it("renders nothing without a breakdown", () => {
    const { container } = render(<RunErrorBreakdownCard breakdown={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows plain-language headline and cause while keeping raw error collapsed", () => {
    render(<RunErrorBreakdownCard breakdown={singleResultBreakdown} />);
    expect(screen.getByTestId("run-error-breakdown")).toBeInTheDocument();
    expect(
      screen.getByText("The only result in this run ended in an error."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Your MCP server returned an error."),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/ERROR at Row:1:Column:25/),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("error-card-copy")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    expect(
      screen.getByText("Inspect the failing trace and your MCP server logs."),
    ).toBeInTheDocument();
    expect(screen.getByText("Run the suite again.")).toBeInTheDocument();
    expect(screen.getByText("Recorded error")).toBeInTheDocument();
    expect(
      screen.getByText(
        '[{"message":"ERROR at Row:1:Column:25","errorCode":"[REDACTED]"}]',
      ),
    ).toBeInTheDocument();
  });

  it("formats multiple cause groups on the face and separates recorded errors in details", () => {
    const multi: RunErrorBreakdownView = {
      errored: 3,
      finished: 5,
      headline: "3 of 5 results in this run ended in an error.",
      groups: [
        {
          cause: "serverUnreachable",
          title: "Couldn't connect to your MCP server",
          errors: [{ message: "connect ECONNREFUSED", count: 2 }],
          count: 2,
        },
        {
          cause: "serverError",
          title: "Your MCP server returned an error",
          errors: [{ message: "Missing required input filterId", count: 1 }],
          count: 1,
        },
      ],
    };

    render(<RunErrorBreakdownCard breakdown={multi} />);
    expect(
      screen.getByText(
        "Couldn't connect to your MCP server (2 results). Your MCP server returned an error (1 result).",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/ECONNREFUSED/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    expect(
      screen.getByText("Check that your MCP server is running and reachable."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Inspect the failing trace and your MCP server logs."),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Run the suite again.")).toHaveLength(1);
    expect(screen.getByText("Recorded errors")).toBeInTheDocument();
    expect(screen.getByText(/connect ECONNREFUSED \(2 results\)/)).toBeInTheDocument();
    expect(
      screen.getByText(/Missing required input filterId \(1 result\)/),
    ).toBeInTheDocument();
  });
});

describe("RunErrorBreakdownCard — organization AI provider refusals", () => {
  const refused: RunErrorBreakdownView = {
    errored: 1,
    finished: 1,
    headline: "The only result in this run ended in an error.",
    groups: [
      {
        cause: "orgProviders",
        title: "An organization admin needs to add or reconnect an AI provider",
        errors: [
          { message: "The anthropic provider isn't turned on", count: 1 },
        ],
        count: 1,
      },
    ],
  };

  beforeEach(() => {
    handoff.orgId.mockClear();
    handoff.manage = undefined;
  });

  it("links an org admin to the organization's AI providers", () => {
    const manage = vi.fn();
    handoff.manage = manage;
    render(<RunErrorBreakdownCard breakdown={refused} projectId="p1" />);
    expect(handoff.orgId).toHaveBeenCalledWith("org_1");
    fireEvent.click(
      screen.getByRole("button", { name: "Manage AI providers" }),
    );
    expect(manage).toHaveBeenCalledTimes(1);
  });

  it("leaves a member the cause's pointer to an admin, with no action button", () => {
    handoff.manage = undefined;
    render(<RunErrorBreakdownCard breakdown={refused} projectId="p1" />);
    expect(
      screen.queryByRole("button", { name: "Manage AI providers" }),
    ).not.toBeInTheDocument();
  });

  it("omits the provider action for non-orgProviders causes", () => {
    handoff.manage = vi.fn();
    render(<RunErrorBreakdownCard breakdown={breakdown} projectId="p1" />);
    expect(
      screen.queryByRole("button", { name: "Manage AI providers" }),
    ).not.toBeInTheDocument();
  });
});

describe("toNormalizedRunError", () => {
  it("uses warning severity and evaluate troubleshooting docs anchor", () => {
    const { error, rawLabel } = toNormalizedRunError(breakdown);
    expect(error.severity).toBe("warning");
    expect(error.docsAnchor).toBe("/evaluate/troubleshooting");
    expect(error.origin).toBe("user_server");
    expect(rawLabel).toBe("Recorded error");
    expect(error.rawMessage).toBe(
      "Missing required input filterId (26 results)",
    );
  });
});
