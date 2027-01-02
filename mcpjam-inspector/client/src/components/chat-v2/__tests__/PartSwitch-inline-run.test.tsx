import type { ComponentProps, ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PartSwitch } from "../thread/part-switch";
import { withPageServices } from "@/test/page-services";
import { TRANSCRIPT_TOOL_VIEWS, withDevtools } from "@/test/devtools";
import { createPlaygroundTools } from "@/components/playground-tools/playground-tools-handle";
import type { ClientPageServerRequests } from "@/components/client-workspace/client-page-services";

vi.mock("../thread/use-forwarded-widget-calls", () => ({
  useForwardedWidgetCalls: () => ({ approvals: [], call: vi.fn() }),
}));
vi.mock("../thread/widget-replay", () => ({ WidgetReplay: () => null }));
vi.mock("@/state/app-state-context", () => {
  // Run needs the tool's server connected.
  const appState = {
    projects: { default: { sharedProjectId: "project-1" } },
    activeProjectId: "default",
    selectedServer: "server-1",
    servers: { "server-1": { connectionStatus: "connected" } },
  };
  return {
    useSharedAppState: () => appState,
    useOptionalSharedAppState: () => appState,
  };
});
vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: (selector: (state: { themeMode: string }) => unknown) =>
    selector({ themeMode: "light" }),
}));
vi.mock("@/components/ui/json-editor", () => ({ JsonEditor: () => null }));
vi.mock("../thread/parts/text-part", () => ({ TextPart: () => null }));

const props: ComponentProps<typeof PartSwitch> = {
  role: "assistant",
  part: {
    type: "dynamic-tool",
    toolName: "search",
    toolCallId: "search-call",
    state: "output-available",
    input: { query: "mcp" },
    output: { content: [{ type: "text", text: "3 results" }] },
  },
  // An App's tool, whose card has inline edit.
  toolsMetadata: { search: { ui: { resourceUri: "ui://widget/search.html" } } },
  toolServerMap: { search: "server-1" },
  onSendFollowUp: vi.fn(),
  pipWidgetId: null,
  fullscreenWidgetId: null,
  onRequestPip: vi.fn(),
  onExitPip: vi.fn(),
  onRequestFullscreen: vi.fn(),
  onExitFullscreen: vi.fn(),
};

const PlaygroundTools = withDevtools(
  createPlaygroundTools("playground", TRANSCRIPT_TOOL_VIEWS),
);

/** The card as the Playground shows it; `executeToolApi` answers its Runs. */
function renderToolCard(
  executeToolApi: ClientPageServerRequests["executeToolApi"],
) {
  const reportServerFailure = vi.fn();
  const notifyError = vi.fn();
  const Services = withPageServices({
    servers: { executeToolApi },
    telemetry: { reportServerFailure },
    notifyError,
  });
  const view = render(<PartSwitch {...props} />, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <Services>
        <PlaygroundTools>{children}</PlaygroundTools>
      </Services>
    ),
  });
  return { ...view, reportServerFailure, notifyError };
}

const runReport = {
  source: "widget_tool_run",
  extra: { toolName: "search" },
};

/** Opens the card's editor and runs the call's input unchanged. */
async function runUnchangedInput(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    screen.getByRole("button", { name: "Edit input and output" }),
  );
  await user.click(
    screen.getByRole("button", { name: "Run tool with edited input" }),
  );
}

describe("PartSwitch inline Run", () => {
  it("reports a failed Run and tells the person why it failed", async () => {
    const user = userEvent.setup();
    const failure = new Error("Server closed the connection");
    const { reportServerFailure, notifyError } = renderToolCard(
      vi.fn().mockRejectedValue(failure),
    );

    await runUnchangedInput(user);

    await waitFor(() => expect(notifyError).toHaveBeenCalled());
    expect(reportServerFailure).toHaveBeenCalledExactlyOnceWith(
      failure,
      runReport,
    );
    expect(notifyError).toHaveBeenCalledExactlyOnceWith(
      "Server closed the connection",
    );
  });

  it("reports a stale Run's failure but tells the person only about the newer Run's", async () => {
    const user = userEvent.setup();
    const failRun: ((error: Error) => void)[] = [];
    const { rerender, reportServerFailure, notifyError } = renderToolCard(
      vi.fn(
        () =>
          new Promise<never>((_resolve, reject) => {
            failRun.push(reject);
          }),
      ),
    );

    await runUnchangedInput(user);
    // Run stays off while one is in flight, so a newer Run follows a reset:
    // here, a display-mode switch.
    rerender(<PartSwitch {...props} displayMode="pip" />);
    await runUnchangedInput(user);

    const stale = new Error("The first Run timed out");
    await act(async () => failRun[0](stale));
    expect(reportServerFailure).toHaveBeenCalledExactlyOnceWith(
      stale,
      runReport,
    );
    expect(notifyError).not.toHaveBeenCalled();

    const current = new Error("The second Run timed out");
    await act(async () => failRun[1](current));
    expect(reportServerFailure).toHaveBeenCalledTimes(2);
    expect(reportServerFailure).toHaveBeenLastCalledWith(current, runReport);
    expect(notifyError).toHaveBeenCalledExactlyOnceWith(
      "The second Run timed out",
    );
  });
});
