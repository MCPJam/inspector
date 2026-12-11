import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { HostVerifiedAtStamp } from "../HostVerifiedAtStamp";

const DEPLOYED_AT = vi.hoisted(() => Date.UTC(2026, 8, 20));
const { CATALOG_VERIFIED_AT, CATALOG, catalogState } = vi.hoisted(() => {
  const verifiedAt = Date.UTC(2026, 8, 2); // 2026-09-02
  const catalog = {
    hostsById: {
      mcpjam: { id: "mcpjam", verifiedAt },
      cursor: { id: "cursor", verifiedAt },
      unverified: { id: "unverified" },
    },
  };
  return {
    CATALOG_VERIFIED_AT: verifiedAt,
    CATALOG: catalog,
    catalogState: {
      current: {
        status: "live",
        catalog: catalog as unknown,
        version: 1,
        source: "live",
      },
    },
  };
});

const LIVE_STATE = {
  status: "live",
  catalog: CATALOG,
  version: 1,
  source: "live",
};

vi.mock("@/lib/host-compat/use-host-catalog", () => ({
  useHostCatalog: () => catalogState.current,
}));

vi.mock("@mcpjam/sdk/host-compat", () => ({
  getCatalogHost: (
    catalog: {
      hostsById: Record<string, { id: string; verifiedAt?: number }>;
    },
    hostId: string,
  ) => catalog.hostsById[hostId],
}));

// Production web stamps this with the deploy time, which only ever applies to
// the MCPJam profile.
vi.mock("@/generated/mcpjam-web-deployed-at", () => ({
  MCPJAM_WEB_DEPLOYED_AT: DEPLOYED_AT,
}));

afterEach(() => {
  vi.useRealTimers();
  catalogState.current = { ...LIVE_STATE };
});

function renderAt(now: number, hostStyle = "cursor") {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  render(<HostVerifiedAtStamp hostStyle={hostStyle} />);
}

describe("HostVerifiedAtStamp", () => {
  it.each([5, 31])(
    "shows the green Verified pill when the date is %i days old",
    (days) => {
      renderAt(CATALOG_VERIFIED_AT + days * 24 * 60 * 60 * 1000);
      const stamp = screen.getByTestId("host-verified-at-stamp");
      expect(stamp).toHaveTextContent(/^Verified 2026-09-02$/);
      expect(stamp).toHaveAttribute("title", "Last checked 2026-09-02");
      expect(stamp).toHaveClass("text-emerald-700", "dark:text-emerald-400");
      expect(stamp.querySelector("svg.lucide-check")).toBeInTheDocument();
    },
  );

  it("renders nothing for a catalog host we have never verified", () => {
    renderAt(CATALOG_VERIFIED_AT, "unverified");
    expect(screen.queryByTestId("host-verified-at-stamp")).toBeNull();
  });

  it("renders nothing for a client with no catalog row", () => {
    renderAt(CATALOG_VERIFIED_AT, "missing");
    expect(screen.queryByTestId("host-verified-at-stamp")).toBeNull();
  });

  it("still shows the date when the proxy served the bundled fallback catalog", () => {
    // Host Compare reads the fallback catalog too — the header must not go
    // blank while the table shows a date.
    catalogState.current = {
      status: "fallback",
      catalog: CATALOG,
      version: 1,
      source: "bundled",
    };
    renderAt(CATALOG_VERIFIED_AT + 5 * 24 * 60 * 60 * 1000);
    expect(screen.getByTestId("host-verified-at-stamp")).toHaveTextContent(
      "Verified 2026-09-02",
    );
  });

  it("renders nothing while no catalog has loaded", () => {
    catalogState.current = {
      status: "loading",
      catalog: null,
      version: 1,
      source: "live",
    };
    renderAt(CATALOG_VERIFIED_AT);
    expect(screen.queryByTestId("host-verified-at-stamp")).toBeNull();
  });

  it.each([
    ["fresh", DEPLOYED_AT],
    ["stale", DEPLOYED_AT + 31 * 24 * 60 * 60 * 1000],
  ] as const)(
    "hides the stamp for MCPJam even when its deploy date is %s",
    (_, now) => {
      renderAt(now, "mcpjam");
      expect(screen.queryByTestId("host-verified-at-stamp")).toBeNull();
    },
  );
});
