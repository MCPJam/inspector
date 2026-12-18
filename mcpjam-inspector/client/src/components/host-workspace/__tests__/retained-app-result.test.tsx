import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { createPlaygroundTools } from "@/components/playground-tools/playground-tools-handle";
import { REPLAY_TOOL_VIEWS } from "@/components/playground-tools/replay-views";
import { ResultsPanel } from "@/components/tools/ResultsPanel";
import { withDevtools } from "@/test/devtools";
import { RetainedAppResult } from "../RetainedAppResult";
import type { AppRow } from "../ThreadAppPanel";
import type { ThreadAppHandle } from "../thread-app-api";

vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: (selector: (state: { themeMode: string }) => unknown) =>
    selector({ themeMode: "light" }),
}));

const handle: ThreadAppHandle = {
  presentation: "result",
  instanceToken: "t".repeat(43),
  instanceId: "instance-quick-action",
  generation: 1,
  operationId: "op-import-part",
  resourceUri: "ui://app",
  toolTitle: "Import part",
  appToolsEnabled: false,
  widgetContent: { html: "" },
};
const row: AppRow = {
  key: "saved:import_part",
  server: { serverId: "saved", name: "Bits & Bolts Local" },
  declaration: {
    toolName: "import_part",
    title: "Import part",
    kind: "quick-action",
  },
  handle,
  result: { content: [{ type: "text", text: "Imported part 42" }] },
  status: "live",
  abort: new AbortController(),
};

/** The thread's tool card header, as the conversation draws a call. */
const toolCard = () => screen.getByRole("button", { name: /import_part/ });

describe("a result-only quick action's result in the App panel", () => {
  it("shows the Tools tab's ResultsPanel where the page's handle carries it", () => {
    render(<RetainedAppResult row={row} handle={handle} />, {
      wrapper: withDevtools(
        createPlaygroundTools("playground", { "results-panel": ResultsPanel }),
      ),
    });

    expect(screen.getByRole("heading", { name: "Response" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /import_part/ })).toBeNull();
  });

  it.each([
    ["no handle", undefined],
    ["a replay's handle", createPlaygroundTools("replays", REPLAY_TOOL_VIEWS)],
  ])("shows it as the conversation's tool card with %s", (_label, devtools) => {
    render(
      <RetainedAppResult row={row} handle={handle} />,
      devtools ? { wrapper: withDevtools(devtools) } : undefined,
    );

    expect(toolCard()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("heading", { name: "Response" })).toBeNull();
  });
});
