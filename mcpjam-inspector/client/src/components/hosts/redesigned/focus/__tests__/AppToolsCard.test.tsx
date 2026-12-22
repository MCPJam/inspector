import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  emptyHostConfigInputV2,
  type HostConfigInputV2,
} from "@/lib/client-config-v2";
import { AppToolsCard, WebmcpCard } from "../AppToolsCard";

const measured = new Set<string>();
vi.mock("../use-catalog-field-has-data", () => ({
  useCatalogFieldHasData: (fieldId: string) => measured.has(fieldId),
}));

function renderCards(initial?: Partial<HostConfigInputV2>) {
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
      <>
        <AppToolsCard savedDraft={savedDraft} draft={draft} onDraftChange={onDraftChange} />
        <WebmcpCard savedDraft={savedDraft} draft={draft} onDraftChange={onDraftChange} />
      </>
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

beforeEach(() => measured.clear());

describe("App tools and WebMCP toggles", () => {
  it("stay hidden until a client other than MCPJam has data", () => {
    renderCards();
    expect(screen.queryByTestId("app-tools-card")).toBeNull();
    expect(screen.queryByTestId("webmcp-card")).toBeNull();
  });

  it("show only the measured row", () => {
    measured.add("appTools.webmcp");
    renderCards();
    expect(
      screen.getByRole("switch", { name: "App tools (WebMCP)" }),
    ).toBeChecked();
    expect(
      screen.queryByRole("switch", { name: "App tools (MCP Apps)" }),
    ).toBeNull();
    expect(screen.queryByTestId("webmcp-card")).toBeNull();
  });

  it("write an explicit off and collapse back to unset", async () => {
    measured.add("appTools.mcpApps");
    measured.add("webmcp");
    const user = userEvent.setup();
    const { draftRef } = renderCards();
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

  it("show a row this client already stores, with no catalog data", async () => {
    // Set another way (the API, a duplicated client): the switch must stay
    // visible so the stored `false` can be undone.
    const user = userEvent.setup();
    const { draftRef } = renderCards({
      mcpProfile: {
        profileVersion: 1,
        webmcp: false,
        apps: { appTools: { mcpApps: false } },
      },
    });
    const appTools = screen.getByRole("switch", {
      name: "App tools (MCP Apps)",
    });
    const webmcp = screen.getByRole("switch", { name: "WebMCP" });
    expect(appTools).not.toBeChecked();
    expect(webmcp).not.toBeChecked();
    // The unstored sibling row has no data and no value: still hidden.
    expect(
      screen.queryByRole("switch", { name: "App tools (WebMCP)" }),
    ).toBeNull();

    await user.click(appTools);
    await user.click(webmcp);
    expect(draftRef.current.mcpProfile).toBeUndefined();
  });

  it("put a measured true back after switching tabs between off and on", async () => {
    measured.add("appTools.mcpApps");
    measured.add("webmcp");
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
