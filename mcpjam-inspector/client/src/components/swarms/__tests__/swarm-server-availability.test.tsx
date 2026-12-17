import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  SessionServerAvailabilityBadges,
  SwarmOverviewRowAvailabilityTag,
  SwarmServerAvailabilityBanner,
} from "../swarm-server-availability";
import { DETECTOR_STAGE_MAP } from "../findings/findings-derivation-legacy";
import { signalSentence } from "../findings/signal-sentence";
import type {
  RunServerAvailabilitySummary,
  SessionServerAvailabilityEntry,
} from "@/lib/swarm-api";

describe("SwarmServerAvailabilityBanner", () => {
  it("renders nothing for old runs with no serverAvailabilitySummary (never claims server was fine)", () => {
    const { container } = render(
      <SwarmServerAvailabilityBanner summary={undefined} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders nothing for Case 4 (transient outage that recovered, warn: false)", () => {
    const summary: RunServerAvailabilitySummary = {
      totalSessions: 2,
      analyzedSessions: 2,
      updatedAt: 1000,
      servers: [
        {
          serverId: "srv_orders",
          serverName: "orders-server",
          warn: false,
          affectedSessions: 0,
          totalSessions: 2,
          unansweredCalls: 2,
          primaryErrorType: "ECONNREFUSED",
          primaryErrorReason: "unreachable",
        },
      ],
    };
    const { container } = render(
      <SwarmServerAvailabilityBanner summary={summary} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders Case 1 (ECONNREFUSED) with saved name, error wording, and affected/total sessions", () => {
    const summary: RunServerAvailabilitySummary = {
      totalSessions: 1,
      analyzedSessions: 1,
      updatedAt: 1000,
      servers: [
        {
          serverId: "srv_orders",
          serverName: "orders-server",
          warn: true,
          affectedSessions: 1,
          totalSessions: 1,
          unansweredCalls: 2,
          primaryErrorType: "ECONNREFUSED",
          primaryErrorReason: "unreachable",
        },
      ],
    };
    render(<SwarmServerAvailabilityBanner summary={summary} />);
    expect(
      screen.getByTestId("swarm-server-availability-warning"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "orders-server unreachable in 1 of 1 session (2 unanswered calls).",
      ),
    ).toBeInTheDocument();
  });

  it("renders Case 3 (single slow tool timeout) naming the slow tool instead of blaming the whole server", () => {
    const summary: RunServerAvailabilitySummary = {
      totalSessions: 2,
      analyzedSessions: 2,
      updatedAt: 1000,
      servers: [
        {
          serverId: "srv_orders",
          serverName: "orders-server",
          warn: true,
          affectedSessions: 2,
          totalSessions: 2,
          unansweredCalls: 12,
          primaryErrorType: "timeout",
          primaryErrorReason: "timed out",
          slowToolName: "check_inventory",
        },
      ],
    };
    render(<SwarmServerAvailabilityBanner summary={summary} />);
    expect(
      screen.getByText(
        "check_inventory on orders-server timed out in 2 of 2 sessions (12 unanswered calls).",
      ),
    ).toBeInTheDocument();
  });

  it("names the slow tool when timed out with UND_ERR_HEADERS_TIMEOUT", () => {
    const summary: RunServerAvailabilitySummary = {
      totalSessions: 2,
      analyzedSessions: 2,
      updatedAt: 1000,
      servers: [
        {
          serverId: "srv_orders",
          serverName: "orders-server",
          warn: true,
          affectedSessions: 2,
          totalSessions: 2,
          unansweredCalls: 4,
          primaryErrorType: "UND_ERR_HEADERS_TIMEOUT",
          primaryErrorReason: "timed out",
          slowToolName: "check_inventory",
        },
      ],
    };
    render(<SwarmServerAvailabilityBanner summary={summary} />);
    expect(
      screen.getByText(
        "check_inventory on orders-server timed out in 2 of 2 sessions (4 unanswered calls).",
      ),
    ).toBeInTheDocument();
  });

  it("renders Case 5 (two servers, only orders-server down) naming the healthy server separately", () => {
    const summary: RunServerAvailabilitySummary = {
      totalSessions: 1,
      analyzedSessions: 1,
      updatedAt: 1000,
      servers: [
        {
          serverId: "srv_orders",
          serverName: "orders-server",
          warn: true,
          affectedSessions: 1,
          totalSessions: 1,
          unansweredCalls: 2,
          primaryErrorType: "ECONNREFUSED",
          primaryErrorReason: "unreachable",
        },
        {
          serverId: "srv_shipping",
          serverName: "shipping-server",
          warn: false,
          affectedSessions: 0,
          totalSessions: 1,
          unansweredCalls: 0,
        },
      ],
    };
    render(<SwarmServerAvailabilityBanner summary={summary} />);
    expect(
      screen.getByText(
        "orders-server unreachable in 1 of 1 session (2 unanswered calls).",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("swarm-server-availability-healthy"),
    ).toHaveTextContent("Still answering: shipping-server.");
  });

  it("omits warn:false servers with affectedSessions > 0 from 'Still answering'", () => {
    const summary: RunServerAvailabilitySummary = {
      totalSessions: 2,
      analyzedSessions: 2,
      updatedAt: 1000,
      servers: [
        {
          serverId: "srv_orders",
          serverName: "orders-server",
          warn: true,
          affectedSessions: 2,
          totalSessions: 2,
          unansweredCalls: 4,
          primaryErrorType: "ECONNREFUSED",
          primaryErrorReason: "unreachable",
        },
        {
          serverId: "srv_billing",
          serverName: "billing-server",
          warn: false,
          affectedSessions: 1,
          totalSessions: 2,
          unansweredCalls: 1,
          primaryErrorType: "ECONNRESET",
          primaryErrorReason: "connection reset",
        },
      ],
    };
    render(<SwarmServerAvailabilityBanner summary={summary} />);
    expect(
      screen.getByText(
        "orders-server unreachable in 2 of 2 sessions (4 unanswered calls).",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("swarm-server-availability-healthy"),
    ).not.toBeInTheDocument();
  });

  it("omits warn:false servers with affectedSessions === 0 but unansweredCalls > 0 (slow_tool_timeout) from 'Still answering'", () => {
    const summary: RunServerAvailabilitySummary = {
      totalSessions: 2,
      analyzedSessions: 2,
      updatedAt: 1000,
      servers: [
        {
          serverId: "srv_orders",
          serverName: "orders-server",
          warn: true,
          affectedSessions: 2,
          totalSessions: 2,
          unansweredCalls: 4,
          primaryErrorType: "ECONNREFUSED",
          primaryErrorReason: "unreachable",
        },
        {
          serverId: "srv_search",
          serverName: "search-server",
          warn: false,
          affectedSessions: 0,
          totalSessions: 2,
          unansweredCalls: 2,
          primaryErrorType: "timeout",
          primaryErrorReason: "timed out",
          slowToolName: "search_docs",
        },
      ],
    };
    render(<SwarmServerAvailabilityBanner summary={summary} />);
    expect(
      screen.getByText(
        "orders-server unreachable in 2 of 2 sessions (4 unanswered calls).",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("swarm-server-availability-healthy"),
    ).not.toBeInTheDocument();
  });

  it("omits servers with launch failures from 'Still answering' and suppresses the line when launch failures are unresolved", () => {
    const summary: RunServerAvailabilitySummary = {
      totalSessions: 2,
      analyzedSessions: 1,
      updatedAt: 1000,
      servers: [
        {
          serverId: "srv_orders",
          serverName: "orders-server",
          warn: true,
          affectedSessions: 1,
          totalSessions: 2,
          unansweredCalls: 2,
          primaryErrorType: "ECONNREFUSED",
          primaryErrorReason: "unreachable",
        },
        {
          serverId: "srv_shipping",
          serverName: "shipping-server",
          warn: false,
          affectedSessions: 0,
          totalSessions: 2,
          unansweredCalls: 0,
        },
        {
          serverId: "srv_catalog",
          serverName: "catalog-server",
          warn: false,
          affectedSessions: 0,
          totalSessions: 2,
          unansweredCalls: 0,
        },
      ],
    };

    const { rerender } = render(
      <SwarmServerAvailabilityBanner
        summary={summary}
        launchFailureServerIds={new Set(["srv_shipping"])}
      />,
    );
    expect(
      screen.getByTestId("swarm-server-availability-healthy"),
    ).toHaveTextContent("Still answering: catalog-server.");

    rerender(
      <SwarmServerAvailabilityBanner
        summary={summary}
        hasUnknownLaunchFailures
      />,
    );
    expect(
      screen.queryByTestId("swarm-server-availability-healthy"),
    ).not.toBeInTheDocument();
  });

  it("uses analyzedSessions as the denominator when fewer than totalSessions have been analyzed", () => {
    const summary: RunServerAvailabilitySummary = {
      totalSessions: 10,
      analyzedSessions: 2,
      updatedAt: 1000,
      servers: [
        {
          serverId: "srv_orders",
          serverName: "orders-server",
          warn: true,
          affectedSessions: 2,
          totalSessions: 10,
          unansweredCalls: 4,
          primaryErrorType: "ECONNREFUSED",
          primaryErrorReason: "unreachable",
        },
      ],
    };
    render(
      <>
        <SwarmServerAvailabilityBanner summary={summary} />
        <SwarmOverviewRowAvailabilityTag summary={summary} />
      </>,
    );
    expect(
      screen.getByText(
        "orders-server unreachable in 2 of 2 analyzed sessions (4 unanswered calls).",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("swarm-overview-row-server-warning"),
    ).toHaveTextContent("orders-server unreachable (2/2 analyzed)");
  });

  it("renders 3-goal Case 6 (HTTP 503 across 3 goals) with 3 of 3 sessions", () => {
    const summary: RunServerAvailabilitySummary = {
      totalSessions: 3,
      analyzedSessions: 3,
      updatedAt: 1000,
      servers: [
        {
          serverId: "srv_orders",
          serverName: "orders-server",
          warn: true,
          affectedSessions: 3,
          totalSessions: 3,
          unansweredCalls: 6,
          primaryErrorType: "503",
          primaryErrorReason: "returned HTTP 503",
        },
      ],
    };
    render(<SwarmServerAvailabilityBanner summary={summary} />);
    expect(
      screen.getByText(
        "orders-server returned HTTP 503 in 3 of 3 sessions (6 unanswered calls).",
      ),
    ).toBeInTheDocument();
  });
});

describe("SwarmOverviewRowAvailabilityTag", () => {
  it("renders compact chip only when a server warns, and nothing for old runs", () => {
    const { container: empty } = render(
      <SwarmOverviewRowAvailabilityTag summary={undefined} />,
    );
    expect(empty.firstChild).toBeNull();

    render(
      <SwarmOverviewRowAvailabilityTag
        summary={{
          totalSessions: 100,
          analyzedSessions: 100,
          updatedAt: 1000,
          servers: [
            {
              serverId: "srv_orders",
              serverName: "orders-server",
              warn: true,
              affectedSessions: 2,
              totalSessions: 100,
              unansweredCalls: 4,
              primaryErrorType: "ECONNREFUSED",
              primaryErrorReason: "unreachable",
            },
          ],
        }}
      />,
    );
    expect(
      screen.getByTestId("swarm-overview-row-server-warning"),
    ).toHaveTextContent("orders-server unreachable (2/100)");
  });
});

describe("SessionServerAvailabilityBadges", () => {
  it("renders nothing for old sessions, healthy sessions, or recovered transient outages", () => {
    const { container: oldSession } = render(
      <SessionServerAvailabilityBadges entries={undefined} />,
    );
    expect(oldSession.firstChild).toBeNull();

    const recovered: SessionServerAvailabilityEntry[] = [
      {
        serverId: "srv_orders",
        serverName: "orders-server",
        totalCalls: 5,
        answeredCalls: 3,
        unansweredCalls: 2,
        endedUnanswered: false,
        answeringAtEnd: true,
        status: "transient_recovered",
        primaryErrorType: "ECONNREFUSED",
        primaryErrorReason: "unreachable",
      },
      {
        serverId: "srv_shipping",
        serverName: "shipping-server",
        totalCalls: 2,
        answeredCalls: 2,
        unansweredCalls: 0,
        endedUnanswered: false,
        answeringAtEnd: true,
        status: "healthy",
      },
    ];
    const { container: clean } = render(
      <SessionServerAvailabilityBadges entries={recovered} />,
    );
    expect(clean.firstChild).toBeNull();
  });

  it("renders non-destructive pills for down_until_end and slow_tool_timeout", () => {
    const entries: SessionServerAvailabilityEntry[] = [
      {
        serverId: "srv_orders",
        serverName: "orders-server",
        totalCalls: 3,
        answeredCalls: 1,
        unansweredCalls: 2,
        endedUnanswered: true,
        answeringAtEnd: false,
        status: "down_until_end",
        primaryErrorType: "ECONNREFUSED",
        primaryErrorReason: "unreachable",
      },
      {
        serverId: "srv_search",
        serverName: "search-server",
        totalCalls: 4,
        answeredCalls: 2,
        unansweredCalls: 2,
        endedUnanswered: true,
        answeringAtEnd: false,
        status: "slow_tool_timeout",
        primaryErrorType: "timeout",
        primaryErrorReason: "timed out",
        slowToolName: "search_docs",
      },
    ];
    render(<SessionServerAvailabilityBadges entries={entries} />);
    const badges = screen.getAllByTestId("session-server-availability-badge");
    expect(badges).toHaveLength(2);
    expect(badges[0]).toHaveTextContent("orders-server unreachable");
    expect(badges[1]).toHaveTextContent("search_docs timed out");
  });
});

describe("server_outage Findings & Insights wiring", () => {
  it("maps server_outage to response/fail in DETECTOR_STAGE_MAP", () => {
    expect(DETECTOR_STAGE_MAP.server_outage).toEqual({
      stage: "response",
      tone: "fail",
    });
  });

  it("formats server_outage signal sentences with exact session counts", () => {
    expect(
      signalSentence({
        detector: "server_outage",
        subjectKind: "server",
        subjectId: "srv_orders",
        subjectLabel: "orders-server",
        affectedSessions: 1,
        sliceTotal: 1,
        exemplarSessionIds: ["s1"],
        contrastSessionIds: [],
        severityScore: 100,
      }),
    ).toBe("orders-server stopped answering in 1 of 1 session");

    expect(
      signalSentence({
        detector: "server_outage",
        subjectKind: "server",
        subjectId: "srv_orders",
        subjectLabel: "orders-server",
        affectedSessions: 3,
        sliceTotal: 3,
        exemplarSessionIds: ["s1", "s2", "s3"],
        contrastSessionIds: [],
        severityScore: 100,
      }),
    ).toBe("orders-server stopped answering in 3 of 3 sessions");
  });
});
