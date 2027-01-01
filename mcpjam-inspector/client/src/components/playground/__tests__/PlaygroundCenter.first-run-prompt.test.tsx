import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { completeOnboarding, mockPlaygroundMain, playgroundState } = vi.hoisted(
  () => ({
    completeOnboarding: vi.fn(),
    mockPlaygroundMain: vi.fn(),
    playgroundState: {
      loadingState: { kind: "ready" },
      onboarding: {
        isGuidedPostConnect: false,
        isFirstRunUnfinished: false,
        completeOnboarding: vi.fn(),
      },
      firstRunComposerSeed: false,
      firstRunSubmitBlocked: false,
      isExecuting: false,
      selectedTool: null,
      invokingMessage: null,
      pendingExecution: null,
      handleExecutionInjected: vi.fn(),
      setWidgetState: vi.fn(),
      deviceType: "desktop",
      setDeviceType: vi.fn(),
      savedRequestsHook: {
        saveDialogState: {
          isOpen: false,
          defaults: { title: "", description: "" },
        },
        closeSaveDialog: vi.fn(),
        handleSaveDialogSubmit: vi.fn(),
      },
    },
  }),
);

vi.mock("@/components/ui-playground/hooks/use-playground-state", () => ({
  PLAYGROUND_FIRST_RUN_PROMPT: "What can this server do?",
  usePlaygroundStateContext: () => playgroundState,
}));

vi.mock("@/components/ui-playground/PlaygroundMain", () => ({
  PlaygroundMain: (props: {
    onFirstMessageSent?: () => void;
    onAutoRunStarted?: () => void;
  }) => {
    mockPlaygroundMain(props);
    return (
      <button type="button" onClick={props.onFirstMessageSent}>
        Send first message
      </button>
    );
  },
}));

vi.mock("@/components/tools/SaveRequestDialog", () => ({
  default: () => <div data-testid="save-request-dialog" />,
}));

import { PlaygroundCenter } from "../PlaygroundCenter";
import { createPlaygroundTools } from "@/components/playground-tools/playground-tools-handle";
import { PLAYGROUND_TOOL_VIEWS } from "@/components/playground-tools/tool-views";
import { withDevtools } from "@/test/devtools";
import {
  readHomeChecklistAutorun,
  writeHomeChecklistAutorun,
} from "@/components/home/checklist/playground-autorun";

describe("PlaygroundCenter first-run prompt handoff", () => {
  beforeEach(() => {
    mockPlaygroundMain.mockClear();
    completeOnboarding.mockClear();
    playgroundState.onboarding.completeOnboarding = completeOnboarding;
  });

  it("gives the chat the handle the Playground tab makes for its rails too", () => {
    const tabDevtools = createPlaygroundTools("playground", {});
    render(<PlaygroundCenter enableMultiModelChat />, {
      wrapper: withDevtools(tabDevtools),
    });
    const { devtools } = mockPlaygroundMain.mock.lastCall![0];
    expect(devtools).toBe(tabDevtools);
  });

  it("draws the Tools tab's Save request dialog only from the tab's handle", () => {
    const bare = render(<PlaygroundCenter enableMultiModelChat />);
    expect(screen.queryByTestId("save-request-dialog")).toBeNull();
    bare.unmount();

    render(<PlaygroundCenter enableMultiModelChat />, {
      wrapper: withDevtools(
        createPlaygroundTools("playground", PLAYGROUND_TOOL_VIEWS),
      ),
    });
    expect(screen.getByTestId("save-request-dialog")).toBeInTheDocument();
  });

  it("prefills and highlights the general prompt without auto-sending it", () => {
    const onFirstRunPromptConsumed = vi.fn();

    render(
      <PlaygroundCenter
        enableMultiModelChat
        firstRunPrompt="What can this server do?"
        onFirstRunPromptConsumed={onFirstRunPromptConsumed}
      />,
    );

    expect(mockPlaygroundMain).toHaveBeenCalledWith(
      expect.objectContaining({
        initialInput: "What can this server do?",
        initialInputTypewriter: true,
        pulseSubmit: true,
      }),
    );
    expect(onFirstRunPromptConsumed).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Send first message" }));

    expect(onFirstRunPromptConsumed).toHaveBeenCalledOnce();
    expect(completeOnboarding).not.toHaveBeenCalled();
  });

  it("drops Home's prompt once a mount tries it, and keeps it for a mount that didn't", () => {
    writeHomeChecklistAutorun({
      prompt: "What can this server do?",
      progressKey: "k",
    });
    const first = render(<PlaygroundCenter enableMultiModelChat />);
    expect(mockPlaygroundMain).toHaveBeenLastCalledWith(
      expect.objectContaining({ autoRunInput: "What can this server do?" }),
    );
    first.unmount();
    expect(readHomeChecklistAutorun()).not.toBeNull();

    render(<PlaygroundCenter enableMultiModelChat />);
    mockPlaygroundMain.mock.lastCall?.[0].onAutoRunStarted();
    expect(readHomeChecklistAutorun()).toBeNull();
  });

  it("drops Home's prompt when the user sends before the auto-run commits", () => {
    writeHomeChecklistAutorun({
      prompt: "What can this server do?",
      progressKey: "k",
    });
    render(<PlaygroundCenter enableMultiModelChat />);
    fireEvent.click(screen.getByRole("button", { name: "Send first message" }));
    expect(readHomeChecklistAutorun()).toBeNull();
  });
});
