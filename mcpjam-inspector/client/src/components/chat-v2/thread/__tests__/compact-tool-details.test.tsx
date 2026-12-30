import { fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import type { UIMessage } from "@ai-sdk/react";
import { describe, expect, it, vi } from "vitest";
import { ScenarioHostStyleProvider } from "@/contexts/scenario-client-style-context";
import { PreferencesStoreProvider } from "@/stores/preferences/preferences-provider";
import { Thread } from "../../thread";

vi.mock("../mcp-apps/use-widget-host", () => ({
  InspectorWidgetHostProvider: ({ children }: { children: ReactNode }) =>
    children,
}));
vi.mock("@/components/ui/json-editor", () => ({
  JsonEditor: ({ value }: { value: unknown }) => (
    <pre>{JSON.stringify(value)}</pre>
  ),
}));

const call = (id: string, tool: string, extra: Record<string, unknown>) => ({
  type: `tool-${tool}`,
  toolCallId: id,
  input: { query: "secret question" },
  ...extra,
});

const messages = [
  {
    id: "answer",
    role: "assistant",
    parts: [
      call("a", "search_lamps", {
        state: "output-available",
        output: { note: "secret answer" },
      }),
      call("b", "read_mcp_resource", {
        state: "output-error",
        errorText: "secret error",
      }),
      call("c", "ship_lamp", { state: "input-available" }),
    ],
  },
] as unknown as UIMessage[];

const appCall = {
  id: "a:app-tool:0",
  parentToolCallId: "a",
  toolName: "app_refresh",
  input: { query: "secret question" },
  output: { note: "secret answer" },
  status: "success" as const,
  startedAt: 1,
};

function renderChat(props: Partial<ComponentProps<typeof Thread>>) {
  return render(
    <PreferencesStoreProvider themeMode="light" themePreset="default">
      <ScenarioHostStyleProvider value="mcpjam">
        <Thread
          messages={messages}
          model={{ id: "m", name: "Model", provider: "anthropic" }}
          toolsMetadata={{}}
          toolServerMap={{}}
          sendFollowUpMessage={vi.fn()}
          isLoading={false}
          appToolInvocationsOverride={[appCall]}
          minimalMode
          {...props}
        />
      </ScenarioHostStyleProvider>
    </PreferencesStoreProvider>,
  );
}

/** Opens everything a person can open. */
function openAll() {
  // While a call runs, the group's button carries that call's name.
  fireEvent.click(screen.getByRole("button", { name: /^Ship lamp/ }));
  for (const row of screen.getAllByRole("button")) {
    if (row.getAttribute("aria-expanded") === "false") fireEvent.click(row);
  }
}

describe("tool details in a compact MCPJam chat", () => {
  it("shows a study's tester which tools ran and how, never their data", () => {
    const { container } = renderChat({});
    openAll();

    for (const tool of ["search_lamps", "read_mcp_resource", "ship_lamp"]) {
      expect(screen.getByText(tool)).toBeInTheDocument();
    }
    expect(screen.getByText("Search lamps")).toBeInTheDocument();
    expect(screen.getByLabelText("Done")).toBeInTheDocument();
    expect(screen.getByLabelText("Failed")).toBeInTheDocument();
    expect(screen.getByLabelText("Running")).toBeInTheDocument();
    expect(screen.getByText("app_refresh")).toBeInTheDocument();
    expect(container.innerHTML).not.toContain("secret");
  });

  it("keeps input, output and errors in Ask MCPJam", () => {
    const { container } = renderChat({ showToolDetails: true });
    openAll();

    expect(screen.getByText("Search lamps · secret question")).toBeVisible();
    expect(container.innerHTML).toContain("secret answer");
    expect(container.innerHTML).toContain("secret error");
    expect(screen.getByRole("button", { name: "Data" })).toBeInTheDocument();
  });
});
