import { useState } from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  emptyHostConfigInputV2,
  type HostConfigInputV2,
} from "@/lib/client-config-v2";
import { AppToolsCard, WebmcpCard } from "../AppToolsCard";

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

describe("App tools and WebMCP toggles", () => {
  const labels = ["WebMCP", "App tools (MCP Apps)", "App tools (WebMCP)"];

  it("shows all three switches on by default without catalog data", () => {
    renderCards();
    for (const name of labels) {
      expect(screen.getByRole("switch", { name })).toBeChecked();
    }
  });

  it("write an explicit off and collapse back to unset", async () => {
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

  it("keeps all switches usable after restoring defaults and reopening the tabs", async () => {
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
    expect(draftRef.current.mcpProfile).toBeUndefined();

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
