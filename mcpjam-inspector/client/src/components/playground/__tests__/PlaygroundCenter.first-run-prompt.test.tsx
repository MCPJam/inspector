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
  default: () => null,
}));

import { PlaygroundCenter } from "../PlaygroundCenter";
import { PLAYGROUND_TOOLS } from "@/shared/client-surfaces";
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

  it("gives the chat every Playground tool the registry lists", () => {
    render(<PlaygroundCenter enableMultiModelChat />);
    const { devtools } = mockPlaygroundMain.mock.lastCall![0];
    expect(devtools.surface).toBe("playground");
    expect(devtools.tools).toEqual(PLAYGROUND_TOOLS);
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
