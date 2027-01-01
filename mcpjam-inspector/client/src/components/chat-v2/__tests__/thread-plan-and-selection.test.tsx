import type { ReactNode } from "react";
import { act, fireEvent, screen } from "@testing-library/react";
import type { UIMessage } from "@ai-sdk/react";
import { expect, it, vi } from "vitest";
import { renderWithProviders } from "@/test";
import { InspectorPageServices } from "@/test/inspector-page-services";
import { AppStateProvider } from "@/state/app-state-context";
import { initialAppState } from "@/state/app-types";
import { PreferencesStoreProvider } from "@/stores/preferences/preferences-provider";
import { Thread } from "../thread";

vi.mock("../thread/mcp-apps/use-widget-host", () => ({
  InspectorWidgetHostProvider: ({ children }: { children: ReactNode }) =>
    children,
}));

const model = {
  id: "test",
  name: "Test",
  provider: "openai" as const,
  contextWindow: 8192,
};

const messages: UIMessage[] = [
  { id: "ask", role: "user", parts: [{ type: "text", text: "Fix it" }] },
  {
    id: "reply",
    role: "assistant",
    parts: [
      {
        type: "data-harness-plan",
        id: "plan",
        data: { steps: [{ step: "Write the fix", status: "inProgress" }] },
      },
      { type: "text", text: "One pool is enough" },
    ],
  },
];

const thread = (isLoading: boolean, onAsk?: (passage: string) => void) => (
  <PreferencesStoreProvider themeMode="light" themePreset="default">
    <AppStateProvider appState={initialAppState}>
      <InspectorPageServices>
        <Thread
          messages={messages}
          model={model}
          sendFollowUpMessage={() => {}}
          isLoading={isLoading}
          toolsMetadata={{}}
          toolServerMap={{}}
          onAskAboutSelection={onAsk}
        />
      </InspectorPageServices>
    </AppStateProvider>
  </PreferencesStoreProvider>
);

function highlight(text: string) {
  const node = screen.getByText(text).firstChild!;
  act(() => {
    document
      .getSelection()!
      .setBaseAndExtent(node, 0, node, node.textContent!.length);
  });
  fireEvent.pointerUp(document);
}

it("moves a plan's current step only while its turn runs", () => {
  const { rerender } = renderWithProviders(thread(true));
  expect(screen.getByLabelText("In progress")).toHaveClass("animate-spin");
  rerender(thread(false));
  expect(screen.getByLabelText("In progress")).not.toHaveClass("animate-spin");
});

it("hands over text highlighted in a reply, never in a prompt", () => {
  const onAsk = vi.fn();
  renderWithProviders(thread(false, onAsk));
  highlight("Fix it");
  expect(screen.queryByText("Ask about this")).toBeNull();
  highlight("One pool is enough");
  fireEvent.click(screen.getByRole("button", { name: "Ask about this" }));
  expect(onAsk).toHaveBeenCalledExactlyOnceWith("One pool is enough");
});

it("offers nothing where there is no message box", () => {
  renderWithProviders(thread(false));
  highlight("One pool is enough");
  expect(screen.queryByText("Ask about this")).toBeNull();
});
