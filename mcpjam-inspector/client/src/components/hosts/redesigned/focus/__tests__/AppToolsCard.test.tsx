import { useState } from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  emptyHostConfigInputV2,
  type HostConfigInputV2,
} from "@/lib/client-config-v2";
import { bundledHostCompatCatalog } from "@mcpjam/sdk/host-compat";
import { HostCatalogProvider } from "@/lib/host-compat/use-host-catalog";
import { AppToolsCard, WebmcpCard } from "../AppToolsCard";

const allOn = {
  profileVersion: 1,
  webmcp: true,
  apps: { appTools: { mcpApps: true, webmcp: true } },
};

function renderCards(
  initial?: Partial<HostConfigInputV2>,
  otherProfile?: Record<string, unknown>,
) {
  const { mcpjam, claude } = bundledHostCompatCatalog().hostsById;
  const catalog = {
    hostsById: {
      mcpjam: { ...mcpjam, mcpProfile: allOn },
      claude: {
        ...claude,
        unconfirmedTools: undefined,
        mcpProfile: otherProfile,
      },
    },
  };
  const draftRef: { current: HostConfigInputV2 } = {
    current: emptyHostConfigInputV2({ hostStyle: "claude", ...initial }),
  };
  const savedDraft = draftRef.current;
  function Harness({ hidden }: { hidden?: boolean }) {
    const [draft, setDraft] = useState(draftRef.current);
    draftRef.current = draft;
    const onDraftChange = (
      updater: (prev: HostConfigInputV2) => HostConfigInputV2,
    ) =>
      setDraft((prev) => {
        const next = updater(prev);
        draftRef.current = next;
        return next;
      });
    if (hidden) return null;
    return (
      <HostCatalogProvider
        value={{ status: "live", catalog, version: 1, source: "test" }}
      >
        <AppToolsCard
          savedDraft={savedDraft}
          draft={draft}
          onDraftChange={onDraftChange}
        />
        <WebmcpCard
          savedDraft={savedDraft}
          draft={draft}
          onDraftChange={onDraftChange}
        />
      </HostCatalogProvider>
    );
  }
  const { rerender } = render(<Harness />);
  return {
    draftRef,
    switchTabs() {
      rerender(<Harness hidden />);
      rerender(<Harness />);
    },
  };
}

describe("App tools and WebMCP toggles", () => {
  const labels = ["WebMCP", "App tools (MCP Apps)", "App tools (WebMCP)"];

  it("hides both cards when only MCPJam has measurements", () => {
    renderCards();
    expect(screen.queryByTestId("app-tools-card")).toBeNull();
    expect(screen.queryByTestId("webmcp-card")).toBeNull();
  });

  it.each([
    { name: labels[0], profile: { webmcp: true } },
    { name: labels[1], profile: { apps: { appTools: { mcpApps: false } } } },
    { name: labels[2], profile: { apps: { appTools: { webmcp: true } } } },
  ])(
    "shows only $name when another client has that value",
    ({ name, profile }) => {
      renderCards(undefined, profile);
      expect(screen.getAllByRole("switch")).toHaveLength(1);
      expect(screen.getByRole("switch", { name })).toBeChecked();
    },
  );

  it("lets a client opt into unconfirmed tools and turn them off again", async () => {
    const user = userEvent.setup();
    const profile =
      bundledHostCompatCatalog().hostsById["claude-code-desktop"]!.mcpProfile;
    const { draftRef } = renderCards({
      mcpProfile: { profileVersion: 1, ...profile },
    });
    for (const name of labels) {
      const toggle = screen.getByRole("switch", { name });
      expect(toggle).not.toBeChecked();
      await user.click(toggle);
      expect(toggle).toBeChecked();
      await user.click(toggle);
      expect(toggle).not.toBeChecked();
    }
    expect(draftRef.current.mcpProfile).toEqual(profile);
  });

  it("keeps a saved override visible without exposing its siblings", () => {
    renderCards({
      mcpProfile: { profileVersion: 1, apps: { appTools: { webmcp: false } } },
    });
    expect(screen.getAllByRole("switch")).toHaveLength(1);
    expect(screen.getByRole("switch", { name: labels[2] })).not.toBeChecked();
  });

  it("returns an initially unset switch to the default without saving an override", async () => {
    const user = userEvent.setup();
    const { draftRef } = renderCards(undefined, allOn);
    const appTools = () =>
      screen.getByRole("switch", { name: "App tools (MCP Apps)" });
    const webmcp = () => screen.getByRole("switch", { name: "WebMCP" });

    await user.click(appTools());
    expect(appTools()).toHaveFocus();
    expect(draftRef.current.mcpProfile?.apps?.appTools).toEqual({
      mcpApps: false,
    });
    expect(appTools()).not.toBeChecked();
    await user.click(appTools());
    expect(draftRef.current.mcpProfile).toBeUndefined();

    await user.click(webmcp());
    expect(draftRef.current.mcpProfile).toEqual({
      profileVersion: 1,
      webmcp: false,
    });
    await user.click(webmcp());
    expect(draftRef.current.mcpProfile).toBeUndefined();
  });

  it("keeps saved switches usable after turning them back on without catalog data", async () => {
    const user = userEvent.setup();
    const { draftRef, switchTabs } = renderCards({
      mcpProfile: {
        profileVersion: 1,
        webmcp: false,
        apps: { appTools: { mcpApps: false, webmcp: false } },
      },
    });
    for (const name of labels) {
      const toggle = screen.getByRole("switch", { name });
      expect(toggle).not.toBeChecked();
      await user.click(toggle);
    }
    expect(draftRef.current.mcpProfile).toEqual(allOn);

    switchTabs();
    for (const name of labels) {
      const toggle = screen.getByRole("switch", { name });
      expect(toggle).toBeChecked();
      await user.click(toggle);
      expect(toggle).not.toBeChecked();
    }
  });

  it("put a measured true back after switching tabs between off and on", async () => {
    const user = userEvent.setup();
    const { draftRef, switchTabs } = renderCards({
      mcpProfile: {
        profileVersion: 1,
        webmcp: true,
        apps: { appTools: { mcpApps: true } },
      },
    });
    const appTools = () =>
      screen.getByRole("switch", { name: "App tools (MCP Apps)" });
    const webmcp = () => screen.getByRole("switch", { name: "WebMCP" });

    await user.click(appTools());
    await user.click(webmcp());
    expect(draftRef.current.mcpProfile).toEqual({
      profileVersion: 1,
      webmcp: false,
      apps: { appTools: { mcpApps: false } },
    });

    switchTabs();
    await user.click(appTools());
    await user.click(webmcp());
    expect(draftRef.current.mcpProfile).toEqual({
      profileVersion: 1,
      webmcp: true,
      apps: { appTools: { mcpApps: true } },
    });
  });
});
