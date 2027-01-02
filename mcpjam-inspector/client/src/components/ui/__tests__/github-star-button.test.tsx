import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@mcpjam/design-system/tooltip";
import { GitHubStarButton } from "../github-star-button";

const mode = vi.hoisted(() => ({ hosted: false }));
vi.mock("@/lib/config", () => ({
  get HOSTED_MODE() {
    return mode.hosted;
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.removeItem("gh-stars:MCPJam/inspector");
  mode.hosted = false;
});

describe.each(["header", "settings"] as const)("%s star count", (location) => {
  it.each([
    { install: "self-hosted", hosted: true, doNotTrack: true, calls: 0 },
    { install: "cloud", hosted: true, doNotTrack: false, calls: 1 },
    { install: "local", hosted: false, doNotTrack: false, calls: 1 },
    { install: "local opt-out", hosted: false, doNotTrack: true, calls: 1 },
  ])(
    "makes $calls cold requests on $install",
    ({ hosted, doNotTrack, calls }) => {
      mode.hosted = hosted;
      vi.stubGlobal("__MCP_RUNTIME_CONFIG__", { doNotTrack });
      const fetch = vi.fn().mockResolvedValue({ ok: false });
      vi.stubGlobal("fetch", fetch);
      render(
        <TooltipProvider>
          <GitHubStarButton
            location={location}
            prompt={location === "header"}
          />
        </TooltipProvider>,
      );
      expect(screen.getByRole("link")).toHaveAttribute(
        "href",
        "https://github.com/MCPJam/inspector",
      );
      expect(fetch).toHaveBeenCalledTimes(calls);
    },
  );

  it("shows a cached count without fetching on self-hosted installs", () => {
    mode.hosted = true;
    vi.stubGlobal("__MCP_RUNTIME_CONFIG__", { doNotTrack: true });
    vi.stubGlobal("fetch", vi.fn());
    sessionStorage.setItem(
      "gh-stars:MCPJam/inspector",
      JSON.stringify({ count: 321, ts: Date.now() }),
    );
    render(
      <TooltipProvider>
        <GitHubStarButton location={location} />
      </TooltipProvider>,
    );
    expect(screen.getByText("321")).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("GitHubStarButton", () => {
  it("shows a tooltip on hover", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) }),
    );
    render(
      <TooltipProvider delayDuration={0}>
        <GitHubStarButton location="header" />
      </TooltipProvider>,
    );
    await userEvent.hover(
      screen.getByRole("link", { name: "Star MCPJam/inspector on GitHub" }),
    );
    expect(
      (await screen.findAllByText("Star us on GitHub")).length,
    ).toBeGreaterThan(0);
  });

  it("hides the Star label below the sm breakpoint", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) }),
    );
    render(
      <TooltipProvider delayDuration={0}>
        <GitHubStarButton location="header" />
      </TooltipProvider>,
    );
    expect(screen.getByText("Star")).toHaveClass("hidden", "sm:inline");
  });
});
