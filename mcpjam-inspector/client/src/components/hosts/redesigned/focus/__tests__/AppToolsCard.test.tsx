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
  function Harness() {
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
    return (
      <>
        <AppToolsCard draft={draft} onDraftChange={onDraftChange} />
        <WebmcpCard draft={draft} onDraftChange={onDraftChange} />
      </>
    );
  }
  render(<Harness />);
  return { draftRef };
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
});
