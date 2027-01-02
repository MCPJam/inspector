import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render as renderBare,
  screen,
  fireEvent,
  createEvent,
  waitFor,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { InspectorPageServices } from "@/test/inspector-page-services";
import { withDevtools } from "@/test/devtools";
import { createPlaygroundTools } from "@/components/playground-tools/playground-tools-handle";
import { PLAYGROUND_TOOL_VIEWS } from "@/components/playground-tools/tool-views";

const PlaygroundTools = withDevtools(
  createPlaygroundTools("playground", PLAYGROUND_TOOL_VIEWS),
);

// The Playground's composer: the Inspector's services and its tools.
const render = (ui: ReactElement) =>
  renderBare(ui, {
    wrapper: ({ children }) => (
      <InspectorPageServices>
        <PlaygroundTools>{children}</PlaygroundTools>
      </InspectorPageServices>
    ),
  });
import userEvent from "@testing-library/user-event";
import { ChatInput } from "../chat-input";
import { useState } from "react";
import { act } from "@testing-library/react";
import {
  __resetComposerFormStore,
  registerComposerForm,
  useComposerFormStore,
} from "@/components/elicitation/composer-form-store";
import {
  ScenarioHostStyleProvider,
  ScenarioHostThemeProvider,
} from "@/contexts/scenario-client-style-context";
import { PlaygroundTerminalPresentationProvider } from "@/contexts/playground-terminal-presentation";
import type { ModelDefinition } from "@/shared/types";
import { authFetch } from "@/lib/session-token";

vi.mock("@/hooks/useCreditBalance", () => ({
  useCreditBalance: () => ({
    balance: undefined,
    isLoading: false,
    isAuthenticated: false,
    hasWorkOsUser: false,
  }),
}));

vi.mock("@/lib/session-token", () => ({
  authFetch: vi.fn(),
}));

// Passing `onAddServer` mounts the real AddServerModal, which requires an
// AuthKitProvider; the popover behavior under test doesn't need its internals.
vi.mock("@/components/connection/AddServerModal", () => ({
  AddServerModal: () => null,
}));

vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: (selector: (state: { themeMode: "light" }) => unknown) =>
    selector({ themeMode: "light" }),
}));

// Mock child components
vi.mock("../chat-input/model-selector", () => ({
  ModelSelector: ({
    currentModel,
    onModelChange,
  }: {
    currentModel: ModelDefinition;
    onModelChange: (model: ModelDefinition) => void;
  }) => (
    <button
      data-testid="model-selector"
      onClick={() => onModelChange({ ...currentModel, id: "new-model" })}
    >
      {currentModel.name}
    </button>
  ),
}));

vi.mock("../chat-input/system-prompt-selector", () => ({
  SystemPromptSelector: ({
    systemPrompt,
    onSystemPromptChange,
  }: {
    systemPrompt: string;
    onSystemPromptChange: (prompt: string) => void;
  }) => (
    <button
      data-testid="system-prompt-selector"
      onClick={() => onSystemPromptChange("new prompt")}
    >
      System Prompt
    </button>
  ),
}));

vi.mock("../chat-input/context", () => ({
  Context: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="context">{children}</div>
  ),
  ContextTrigger: () => <button data-testid="context-trigger">Context</button>,
  ContextContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  ContextContentHeader: () => null,
  ContextContentBody: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  ContextInputUsage: () => null,
  ContextOutputUsage: () => null,
  ContextMCPServerUsage: () => null,
  ContextSystemPromptUsage: () => null,
}));

const promptsPopover = vi.hoisted(() => ({
  props: null as null | Record<string, any>,
}));
vi.mock("../chat-input/prompts/mcp-prompts-popover", () => ({
  PromptsPopover: (props: Record<string, any>) => {
    promptsPopover.props = props;
    return <div data-testid="prompts-popover" />;
  },
  isMCPPromptsRequested: () => false,
}));

vi.mock("../chat-input/prompts/mcp-prompt-result-card", () => ({
  MCPPromptResultCard: ({ onRemove }: { onRemove: () => void }) => (
    <button data-testid="mcp-prompt-card" onClick={onRemove}>
      Prompt Card
    </button>
  ),
}));

const skillCards = vi.hoisted(() => ({
  props: {} as Record<string, Record<string, any>>,
}));
vi.mock("../chat-input/skills/skill-result-card", () => ({
  SkillResultCard: (props: Record<string, any>) => {
    skillCards.props[props.skillResult.name] = props;
    return <div data-testid="skill-result-card">Skill Card</div>;
  },
}));

vi.mock("../chat-input/attachments/file-attachment-card", () => ({
  FileAttachmentCard: () => (
    <div data-testid="file-attachment-card">File Attachment</div>
  ),
}));

vi.mock("@/hooks/use-textarea-caret-position", () => ({
  useTextareaCaretPosition: () => ({ x: 0, y: 0, height: 20 }),
}));

function installAudioRecordingMocks(options: { emitStopEvent?: boolean } = {}) {
  const emitStopEvent = options.emitStopEvent ?? true;
  const stopTrack = vi.fn();
  const stream = {
    getTracks: () => [{ stop: stopTrack }],
  } as unknown as MediaStream;

  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: vi.fn().mockResolvedValue(stream),
    },
  });

  class MockMediaRecorder {
    static isTypeSupported = vi.fn(() => true);

    state: RecordingState = "inactive";
    mimeType: string;
    ondataavailable: ((event: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;

    constructor(_stream: MediaStream, options?: MediaRecorderOptions) {
      this.mimeType = options?.mimeType ?? "audio/webm";
    }

    start() {
      this.state = "recording";
    }

    requestData() {
      this.ondataavailable?.({
        data: new Blob(["audio bytes"], { type: this.mimeType }),
      });
    }

    stop() {
      this.state = "inactive";
      this.ondataavailable?.({
        data: new Blob(["audio bytes"], { type: this.mimeType }),
      });
      if (emitStopEvent) {
        this.onstop?.();
      }
    }
  }

  vi.stubGlobal("MediaRecorder", MockMediaRecorder);

  return { stopTrack };
}

describe("ChatInput", () => {
  const defaultModel: ModelDefinition = {
    id: "gpt-4",
    name: "GPT-4",
    provider: "openai",
    contextWindow: 8192,
    maxOutputTokens: 4096,
    supportsTools: true,
    supportsVision: false,
    supportsStreaming: true,
  };

  const defaultProps = {
    value: "",
    onChange: vi.fn(),
    onSubmit: vi.fn(),
    stop: vi.fn(),
    currentModel: defaultModel,
    availableModels: [defaultModel],
    harnessScope: "not-client-run" as const,
    onModelChange: vi.fn(),
    systemPrompt: "You are a helpful assistant.",
    onSystemPromptChange: vi.fn(),
    temperature: 0.7,
    onTemperatureChange: vi.fn(),
    onResetChat: vi.fn(),
    mcpPromptResults: [],
    onChangeMcpPromptResults: vi.fn(),
    skillResults: [],
    onChangeSkillResults: vi.fn(),
    onChangeFileAttachments: vi.fn(),
    onRequireToolApprovalChange: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn(() => "blob:http://localhost/chat-input-test"),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn(),
    });
    vi.mocked(authFetch).mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function createMockFile(name: string, type: string): File {
    return new File(["test file contents"], name, { type });
  }

  function createClipboardPasteEvent(
    target: Element,
    options: {
      files?: File[];
      textOnly?: boolean;
    }
  ) {
    const files = options.files ?? [];
    const clipboardData = {
      files,
      items: options.textOnly
        ? [
            {
              kind: "string",
              type: "text/plain",
              getAsFile: () => null,
            },
          ]
        : files.map((file) => ({
            kind: "file",
            type: file.type,
            getAsFile: () => file,
          })),
      types: files.length > 0 ? ["Files"] : ["text/plain"],
    };
    const event = createEvent.paste(target);
    Object.defineProperty(event, "clipboardData", {
      configurable: true,
      value: clipboardData,
    });
    return event;
  }

  function createFileDragData(files: File[]) {
    return {
      files,
      items: files.map((file) => ({
        kind: "file",
        type: file.type,
        getAsFile: () => file,
      })),
      types: ["Files"],
    };
  }

  describe("rendering", () => {
    it("renders textarea with placeholder", () => {
      render(<ChatInput {...defaultProps} placeholder="Type here..." />);

      expect(screen.getByPlaceholderText("Type here...")).toBeInTheDocument();
    });

    it("renders model selector", () => {
      render(<ChatInput {...defaultProps} />);

      expect(screen.getByTestId("model-selector")).toBeInTheDocument();
      expect(screen.getByTestId("model-selector")).toHaveTextContent("GPT-4");
    });

    it("renders system prompt selector", async () => {
      render(<ChatInput {...defaultProps} />);

      expect(screen.getByTestId("system-prompt-selector")).toBeInTheDocument();
    });

    it("shows no Playground tool without a devtools handle", async () => {
      renderBare(
        <ChatInput
          {...defaultProps}
          hasMessages
          tokenUsage={{ inputTokens: 1, outputTokens: 1, totalTokens: 2 }}
          onAddServer={vi.fn()}
          showHostStyleSelector
          hostStyle="claude"
          onHostStyleChange={vi.fn()}
        />,
        { wrapper: InspectorPageServices },
      );

      expect(screen.queryByTestId("system-prompt-selector")).toBeNull();
      expect(screen.queryByTestId("context")).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "Options" }));
      expect(screen.queryByText("System Prompt & Temperature")).toBeNull();
      expect(screen.queryByText("Tool Approval")).toBeNull();
      expect(screen.queryByText("Add server")).toBeNull();
      expect(screen.queryByText("Client Style")).toBeNull();
    });

    it("renders submit button", () => {
      render(<ChatInput {...defaultProps} value="Hello" />);

      expect(
        screen.getByRole("button", { name: "Send message" })
      ).toBeInTheDocument();
    });

    it("uses ChatGPT submit styling inside ChatGPT scenarios", () => {
      render(
        <ScenarioHostStyleProvider value="chatgpt">
          <ChatInput {...defaultProps} value="Hello" />
        </ScenarioHostStyleProvider>
      );

      expect(screen.getByRole("button", { name: "Send message" })).toHaveClass(
        "bg-[#1f1f1f]"
      );
    });

    it("keeps the textarea transparent inside a dark host-scoped composer", () => {
      render(
        <ScenarioHostStyleProvider value="chatgpt">
          <ScenarioHostThemeProvider value="dark">
            <ChatInput {...defaultProps} />
          </ScenarioHostThemeProvider>
        </ScenarioHostStyleProvider>
      );

      expect(screen.getByPlaceholderText("Type your message...")).toHaveClass(
        "bg-transparent",
        "dark:bg-transparent"
      );
    });

    it.each([
      ["claude-code", "❯"],
      ["codex", "›"],
      ["codex-cli", "›"],
    ])("shows a terminal prompt for %s", (hostStyle, marker) => {
      const { rerender } = render(
        <ScenarioHostStyleProvider value={hostStyle}>
          <PlaygroundTerminalPresentationProvider value>
            <ChatInput {...defaultProps} />
          </PlaygroundTerminalPresentationProvider>
        </ScenarioHostStyleProvider>,
      );
      expect(screen.getByText(marker)).toHaveAttribute("aria-hidden", "true");
      const input = screen.getByRole("textbox");
      expect(input).toHaveClass("font-mono", "min-h-0", "md:text-[13px]");
      expect(input).not.toHaveClass("min-h-16");
      expect(input).not.toHaveClass("md:text-sm");

      rerender(
        <ScenarioHostStyleProvider value={hostStyle}>
          <PlaygroundTerminalPresentationProvider value>
            <ChatInput {...defaultProps} sharedClientComposer />
          </PlaygroundTerminalPresentationProvider>
        </ScenarioHostStyleProvider>,
      );
      expect(screen.queryByText(marker)).not.toBeInTheDocument();
      expect(screen.getByRole("textbox")).not.toHaveClass("font-mono");
    });
  });

  describe("input handling", () => {
    it("calls onChange when typing", () => {
      const onChange = vi.fn();
      render(<ChatInput {...defaultProps} onChange={onChange} />);

      const textarea = screen.getByPlaceholderText("Type your message...");
      fireEvent.change(textarea, { target: { value: "Hello" } });

      expect(onChange).toHaveBeenCalledWith("Hello");
    });

    it("shows value in textarea", () => {
      render(<ChatInput {...defaultProps} value="Test message" />);

      const textarea = screen.getByPlaceholderText("Type your message...");
      expect(textarea).toHaveValue("Test message");
    });

    it("places the caret at the end when requested", () => {
      render(
        <ChatInput
          {...defaultProps}
          value="Draw me an MCP architecture diagram"
          moveCaretToEndTrigger={1}
        />
      );

      const textarea = screen.getByPlaceholderText(
        "Type your message..."
      ) as HTMLTextAreaElement;

      expect(document.activeElement).toBe(textarea);
      expect(textarea.selectionStart).toBe(
        "Draw me an MCP architecture diagram".length
      );
      expect(textarea.selectionEnd).toBe(
        "Draw me an MCP architecture diagram".length
      );
    });
  });

  describe("file paste and drop", () => {
    it("attaches pasted clipboard images with a fallback filename", () => {
      const onChangeFileAttachments = vi.fn();
      render(
        <ChatInput
          {...defaultProps}
          onChangeFileAttachments={onChangeFileAttachments}
        />
      );

      const textarea = screen.getByPlaceholderText("Type your message...");
      const file = createMockFile("", "image/png");
      const event = createClipboardPasteEvent(textarea, { files: [file] });
      const preventDefaultSpy = vi.spyOn(event, "preventDefault");

      fireEvent(textarea, event);

      expect(preventDefaultSpy).toHaveBeenCalled();
      expect(onChangeFileAttachments).toHaveBeenCalledTimes(1);
      const attachments = onChangeFileAttachments.mock.calls[0][0];
      expect(attachments).toHaveLength(1);
      expect(attachments[0].file.name).toBe("pasted-image-1.png");
      expect(attachments[0].file.type).toBe("image/png");
      expect(attachments[0].previewUrl).toBe(
        "blob:http://localhost/chat-input-test"
      );
    });

    it("does not intercept plain text paste", () => {
      const onChangeFileAttachments = vi.fn();
      render(
        <ChatInput
          {...defaultProps}
          onChangeFileAttachments={onChangeFileAttachments}
        />
      );

      const textarea = screen.getByPlaceholderText("Type your message...");
      const event = createClipboardPasteEvent(textarea, { textOnly: true });
      const preventDefaultSpy = vi.spyOn(event, "preventDefault");

      fireEvent(textarea, event);

      expect(preventDefaultSpy).not.toHaveBeenCalled();
      expect(onChangeFileAttachments).not.toHaveBeenCalled();
    });

    it("shows a drop overlay and attaches dropped files", () => {
      const onChangeFileAttachments = vi.fn();
      render(
        <ChatInput
          {...defaultProps}
          onChangeFileAttachments={onChangeFileAttachments}
        />
      );

      const composer = screen.getByTestId("chat-input-composer");
      const file = createMockFile("diagram.png", "image/png");
      const dataTransfer = createFileDragData([file]);

      fireEvent.dragEnter(composer, { dataTransfer });

      expect(
        screen.getByText("Drop image or file to attach")
      ).toBeInTheDocument();

      fireEvent.drop(composer, { dataTransfer });

      expect(
        screen.queryByText("Drop image or file to attach")
      ).not.toBeInTheDocument();
      expect(onChangeFileAttachments).toHaveBeenCalledTimes(1);
      const attachments = onChangeFileAttachments.mock.calls[0][0];
      expect(attachments[0].file).toBe(file);
      expect(attachments[0].previewUrl).toBe(
        "blob:http://localhost/chat-input-test"
      );
    });

    it("shows existing validation errors for invalid dropped files", () => {
      const onChangeFileAttachments = vi.fn();
      render(
        <ChatInput
          {...defaultProps}
          onChangeFileAttachments={onChangeFileAttachments}
        />
      );

      const composer = screen.getByTestId("chat-input-composer");
      const file = createMockFile("clip.mp4", "video/mp4");

      fireEvent.drop(composer, { dataTransfer: createFileDragData([file]) });

      expect(onChangeFileAttachments).not.toHaveBeenCalled();
      expect(
        screen.getByText(/clip\.mp4: Unsupported file type/)
      ).toBeInTheDocument();
    });
  });

  describe("form submission", () => {
    it("calls onSubmit when form is submitted", () => {
      const onSubmit = vi.fn((e) => e.preventDefault());
      render(<ChatInput {...defaultProps} value="Hello" onSubmit={onSubmit} />);

      const form = document.querySelector("form");
      if (form) {
        fireEvent.submit(form);
        expect(onSubmit).toHaveBeenCalled();
      }
    });

    it("disables submit when value is empty", () => {
      render(<ChatInput {...defaultProps} value="" />);

      // The submit button should be visually disabled
      const buttons = screen.getAllByRole("button");
      const submitButton = buttons.find(
        (btn) => btn.querySelector("svg.lucide-arrow-up") !== null
      );
      if (submitButton) {
        expect(submitButton).toBeDisabled();
      }
    });

    it("enables submit when value has content", () => {
      render(<ChatInput {...defaultProps} value="Hello" />);

      const buttons = screen.getAllByRole("button");
      const submitButton = buttons.find(
        (btn) => btn.querySelector("svg.lucide-arrow-up") !== null
      );
      if (submitButton) {
        expect(submitButton).not.toBeDisabled();
      }
    });

    it("disables submit when submitDisabled is true even if value has content", () => {
      render(
        <ChatInput {...defaultProps} value="Hello" submitDisabled={true} />
      );

      const buttons = screen.getAllByRole("button");
      const submitButton = buttons.find(
        (btn) => btn.querySelector("svg.lucide-arrow-up") !== null
      );
      expect(submitButton).toBeDefined();
      expect(submitButton).toBeDisabled();
    });

    it("says why Send is off when the model is out of credits", async () => {
      render(
        <ChatInput
          {...defaultProps}
          value="Hello"
          submitDisabled={true}
          submitDisabledReason="Out of MCPJam credits · resets in 3h"
        />
      );

      const submitButton = screen.getByRole("button", { name: "Send message" });
      expect(submitButton).toBeDisabled();
      // The disabled button gets no hover or focus; its wrapper carries the
      // tooltip, and keyboard users can reach it.
      expect(submitButton.parentElement).toHaveAttribute("tabindex", "0");
      await userEvent.setup().hover(submitButton.parentElement!);
      expect(await screen.findByRole("tooltip")).toHaveTextContent(
        "Out of MCPJam credits · resets in 3h"
      );
    });

    it("does not request form submit on Enter when submitDisabled is true", () => {
      const requestSubmitSpy = vi
        .spyOn(HTMLFormElement.prototype, "requestSubmit")
        .mockImplementation(() => {});

      render(
        <ChatInput
          {...defaultProps}
          value="Hello"
          submitDisabled={true}
          onSubmit={vi.fn((e) => e.preventDefault())}
        />
      );

      const textarea = screen.getByPlaceholderText("Type your message...");
      fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

      expect(requestSubmitSpy).not.toHaveBeenCalled();

      requestSubmitSpy.mockRestore();
    });
  });

  describe("onboarding send button", () => {
    it("applies glow animation only when pulseSubmit is true", () => {
      const { rerender } = render(
        <ChatInput {...defaultProps} value="Hello" pulseSubmit={false} />
      );
      let submit = screen
        .getAllByRole("button")
        .find((btn) => btn.querySelector("svg.lucide-arrow-up") !== null);
      expect(submit).toBeDefined();
      expect(submit?.className).not.toContain("animate-onboarding-pulse");

      rerender(
        <ChatInput {...defaultProps} value="Hello" pulseSubmit={true} />
      );
      submit = screen
        .getAllByRole("button")
        .find((btn) => btn.querySelector("svg.lucide-arrow-up") !== null);
      expect(submit?.className).toContain("animate-onboarding-pulse");
    });

    it("uses shadow-none so default button shadow does not read as a constant glow", () => {
      render(<ChatInput {...defaultProps} value="Hello" />);
      const submit = screen
        .getAllByRole("button")
        .find((btn) => btn.querySelector("svg.lucide-arrow-up") !== null);
      expect(submit?.className).toContain("shadow-none");
    });
  });

  describe("disabled state", () => {
    it("disables textarea when disabled prop is true", () => {
      render(<ChatInput {...defaultProps} disabled={true} />);

      const textarea = screen.getByPlaceholderText("Type your message...");
      expect(textarea).toBeDisabled();
    });

    it("shows not-allowed cursor when disabled", () => {
      render(<ChatInput {...defaultProps} disabled={true} />);

      const textarea = screen.getByPlaceholderText("Type your message...");
      expect(textarea.className).toContain("cursor-not-allowed");
    });
  });

  describe("loading state", () => {
    it("shows stop button when loading", () => {
      render(<ChatInput {...defaultProps} isLoading={true} />);

      // Stop button has Square icon
      const buttons = screen.getAllByRole("button");
      const stopButton = buttons.find(
        (btn) => btn.querySelector("svg.lucide-square") !== null
      );
      expect(stopButton).toBeDefined();
      expect(stopButton?.className).not.toContain("bg-destructive");
    });

    it("calls stop when stop button clicked", () => {
      const stop = vi.fn();
      render(<ChatInput {...defaultProps} isLoading={true} stop={stop} />);

      const buttons = screen.getAllByRole("button");
      const stopButton = buttons.find(
        (btn) => btn.querySelector("svg.lucide-square") !== null
      );
      if (stopButton) {
        fireEvent.click(stopButton);
        expect(stop).toHaveBeenCalled();
      }
    });

    it("keeps the textarea editable while loading", () => {
      render(<ChatInput {...defaultProps} isLoading={true} value="Draft" />);

      expect(
        screen.getByPlaceholderText("Type your message...")
      ).not.toBeDisabled();
    });

    it("keeps the options menu enabled while loading", () => {
      render(<ChatInput {...defaultProps} isLoading={true} />);

      expect(screen.getByRole("button", { name: "Options" })).toBeEnabled();
    });

    it("blocks Enter and form submission while a hosted approval can be stopped", () => {
      const onSubmit = vi.fn((event) => event.preventDefault());
      const requestSubmit = vi.spyOn(HTMLFormElement.prototype, "requestSubmit").mockImplementation(() => {});
      render(<ChatInput {...defaultProps} value="Draft" canStop={true} onSubmit={onSubmit} />);
      const input = screen.getByPlaceholderText("Type your message...");
      fireEvent.keyDown(input, { key: "Enter", shiftKey: false });
      expect(requestSubmit).not.toHaveBeenCalled();
      fireEvent.submit(input.closest("form")!);
      expect(onSubmit).not.toHaveBeenCalled();
      requestSubmit.mockRestore();
    });

    it("does not request form submit on Enter while loading", () => {
      const requestSubmitSpy = vi
        .spyOn(HTMLFormElement.prototype, "requestSubmit")
        .mockImplementation(() => {});

      render(
        <ChatInput
          {...defaultProps}
          value="Draft"
          isLoading={true}
          onSubmit={vi.fn((e) => e.preventDefault())}
        />
      );

      fireEvent.keyDown(screen.getByPlaceholderText("Type your message..."), {
        key: "Enter",
        shiftKey: false,
      });

      expect(requestSubmitSpy).not.toHaveBeenCalled();

      requestSubmitSpy.mockRestore();
    });
  });

  describe("submitting state", () => {
    it("shows a disabled spinner in place of Send while the message is being prepared", () => {
      render(<ChatInput {...defaultProps} value="Draft" isSubmitting />);

      const sending = screen.getByRole("button", { name: "Cancel sending" });
      expect(sending).toBeDisabled();
      expect(sending.querySelector("svg.animate-spin")).not.toBeNull();
      expect(
        screen.queryByRole("button", { name: "Send message" }),
      ).not.toBeInTheDocument();
      // The draft stays editable, so the text box keeps focus.
      expect(
        screen.getByPlaceholderText("Type your message..."),
      ).not.toBeDisabled();
    });

    it("cancels the send and focuses the text box when the spinner is clicked", () => {
      const onCancelSubmit = vi.fn();
      render(
        <ChatInput
          {...defaultProps}
          value="Draft"
          isSubmitting
          onCancelSubmit={onCancelSubmit}
        />,
      );

      // A click focuses the button it lands on.
      const cancel = screen.getByRole("button", { name: "Cancel sending" });
      cancel.focus();
      fireEvent.click(cancel);

      expect(onCancelSubmit).toHaveBeenCalledTimes(1);
      expect(screen.getByPlaceholderText("Type your message...")).toHaveFocus();
    });

    it("does not request form submit on Enter while the message is being prepared", () => {
      const requestSubmitSpy = vi
        .spyOn(HTMLFormElement.prototype, "requestSubmit")
        .mockImplementation(() => {});

      const { rerender } = render(
        <ChatInput {...defaultProps} value="Draft" isSubmitting />,
      );
      const textarea = screen.getByPlaceholderText("Type your message...");
      fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });
      expect(requestSubmitSpy).not.toHaveBeenCalled();

      // Control: the same Enter submits once the preparation is over.
      rerender(
        <ChatInput {...defaultProps} value="Draft" isSubmitting={false} />,
      );
      fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });
      expect(requestSubmitSpy).toHaveBeenCalledTimes(1);

      requestSubmitSpy.mockRestore();
    });
  });

  describe("voice input", () => {
    it("uses backend credit context when it is available", async () => {
      installAudioRecordingMocks();
      vi.mocked(authFetch).mockResolvedValue(
        new Response(JSON.stringify({ text: "backend transcript" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );
      const onChange = vi.fn();

      render(
        <ChatInput
          {...defaultProps}
          value=""
          onChange={onChange}
          voiceInputContext={{
            projectId: "project-1",
            selectedServerIds: ["server-1"],
            scenarioId: "scenario-1",
            accessVersion: 2,
          }}
          voiceInputAuthHeaders={{ Authorization: "Bearer user-token" }}
        />
      );

      fireEvent.click(
        screen.getByRole("button", { name: "Start voice input" })
      );

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: "Stop recording voice input" })
        ).toBeInTheDocument();
      });
      expect(screen.getByDisplayValue("Listening...")).toBeInTheDocument();

      fireEvent.click(
        screen.getByRole("button", { name: "Stop recording voice input" })
      );

      await waitFor(() => {
        expect(onChange).toHaveBeenCalledWith("backend transcript");
      });

      expect(authFetch).toHaveBeenCalledWith(
        "/api/web/audio/transcriptions",
        expect.objectContaining({
          method: "POST",
          headers: {
            Authorization: "Bearer user-token",
            "Content-Type": "application/json",
          },
        })
      );
      const [, init] = vi.mocked(authFetch).mock.calls[0];
      const body = JSON.parse(String(init?.body));
      expect(body).toEqual({
        model: "openai/whisper-1",
        projectId: "project-1",
        selectedServerIds: ["server-1"],
        scenarioId: "scenario-1",
        accessVersion: 2,
        input_audio: {
          data: expect.any(String),
          format: "webm",
        },
        audioDurationSeconds: expect.any(Number),
      });
    });

    it("uses MCPJam credit transcription when no project context is available", async () => {
      installAudioRecordingMocks();
      vi.mocked(authFetch).mockResolvedValue(
        new Response(JSON.stringify({ text: "hello there" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );
      const onChange = vi.fn();

      render(
        <ChatInput {...defaultProps} value="Existing" onChange={onChange} />
      );

      fireEvent.click(
        screen.getByRole("button", { name: "Start voice input" })
      );

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: "Stop recording voice input" })
        ).toBeInTheDocument();
      });

      fireEvent.click(
        screen.getByRole("button", { name: "Stop recording voice input" })
      );

      await waitFor(() => {
        expect(onChange).toHaveBeenCalledWith("Existing hello there");
      });

      expect(authFetch).toHaveBeenCalledWith(
        "/api/web/audio/transcriptions",
        expect.objectContaining({
          method: "POST",
          headers: { "Content-Type": "application/json" },
        })
      );
      const [, init] = vi.mocked(authFetch).mock.calls[0];
      const body = JSON.parse(String(init?.body));
      expect(body).toEqual({
        model: "openai/whisper-1",
        input_audio: {
          data: expect.any(String),
          format: "webm",
        },
        audioDurationSeconds: expect.any(Number),
      });
    });

    it("keeps the existing input in listening mode until canceling voice input", async () => {
      installAudioRecordingMocks();
      const onChange = vi.fn();

      render(<ChatInput {...defaultProps} value="" onChange={onChange} />);

      fireEvent.click(
        screen.getByRole("button", { name: "Start voice input" })
      );

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: "Stop recording voice input" })
        ).toBeInTheDocument();
      });
      expect(screen.getByDisplayValue("Listening...")).toBeInTheDocument();

      fireEvent.click(
        screen.getByRole("button", { name: "Cancel voice input" })
      );

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: "Start voice input" })
        ).toBeInTheDocument();
      });
      expect(onChange).not.toHaveBeenCalled();
      expect(authFetch).not.toHaveBeenCalled();
    });

    it("keeps the stop control available if the composer becomes disabled mid-recording", async () => {
      installAudioRecordingMocks();
      vi.mocked(authFetch).mockResolvedValue(
        new Response(JSON.stringify({ text: "still captured" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );
      const onChange = vi.fn();
      const { rerender } = render(
        <ChatInput {...defaultProps} value="" onChange={onChange} />
      );

      fireEvent.click(
        screen.getByRole("button", { name: "Start voice input" })
      );

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: "Stop recording voice input" })
        ).toBeInTheDocument();
      });

      rerender(
        <ChatInput
          {...defaultProps}
          value=""
          onChange={onChange}
          disabled={true}
        />
      );

      const stopButton = screen.getByRole("button", {
        name: "Stop recording voice input",
      });
      expect(stopButton).not.toBeDisabled();

      fireEvent.click(stopButton);

      await waitFor(() => {
        expect(onChange).toHaveBeenCalledWith("still captured");
      });
    });

    it("finalizes recording if the browser never fires the stop event", async () => {
      installAudioRecordingMocks({ emitStopEvent: false });
      vi.mocked(authFetch).mockResolvedValue(
        new Response(JSON.stringify({ text: "fallback transcript" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );
      const onChange = vi.fn();

      render(<ChatInput {...defaultProps} value="" onChange={onChange} />);

      fireEvent.click(
        screen.getByRole("button", { name: "Start voice input" })
      );

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: "Stop recording voice input" })
        ).toBeInTheDocument();
      });

      fireEvent.click(
        screen.getByRole("button", { name: "Stop recording voice input" })
      );

      await waitFor(
        () => {
          expect(onChange).toHaveBeenCalledWith("fallback transcript");
        },
        { timeout: 2500 }
      );
    });

    it("keeps voice input cancellable while transcription is pending", async () => {
      installAudioRecordingMocks();
      let resolveTranscription: ((response: Response) => void) | undefined;
      vi.mocked(authFetch).mockImplementation(
        (_url, init) =>
          new Promise((resolve, reject) => {
            resolveTranscription = resolve;
            const signal = init?.signal;
            if (!(signal instanceof AbortSignal)) return;
            signal.addEventListener("abort", () => {
              reject(new Error("aborted"));
            });
          })
      );

      render(<ChatInput {...defaultProps} value="" onChange={vi.fn()} />);

      fireEvent.click(
        screen.getByRole("button", { name: "Start voice input" })
      );

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: "Stop recording voice input" })
        ).toBeInTheDocument();
      });

      fireEvent.click(
        screen.getByRole("button", { name: "Stop recording voice input" })
      );

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: "Transcribing recording" })
        ).toBeInTheDocument();
      });

      expect(
        screen.queryByRole("button", { name: "Start voice input" })
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Cancel voice input" })
      ).not.toBeDisabled();

      await waitFor(() => {
        expect(resolveTranscription).toBeDefined();
      });
      resolveTranscription!(
        new Response(JSON.stringify({ text: "resolved transcript" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );
      await waitFor(() => {
        expect(
          screen.queryByRole("button", { name: "Transcribing recording" })
        ).not.toBeInTheDocument();
      });
    });

    it("times out hung voice transcription and releases the composer", async () => {
      const realSetTimeout = window.setTimeout.bind(window);
      const setTimeoutSpy = vi
        .spyOn(window, "setTimeout")
        .mockImplementation((handler, timeout, ...args) =>
          realSetTimeout(
            handler,
            typeof timeout === "number" && timeout === 62_000 ? 0 : timeout,
            ...args
          )
        );
      installAudioRecordingMocks();
      vi.mocked(authFetch).mockImplementation(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            const signal = init?.signal;
            if (!(signal instanceof AbortSignal)) return;
            signal.addEventListener("abort", () => {
              reject(new Error("aborted"));
            });
          })
      );
      const onChange = vi.fn();

      try {
        render(<ChatInput {...defaultProps} value="" onChange={onChange} />);

        fireEvent.click(
          screen.getByRole("button", { name: "Start voice input" })
        );

        await waitFor(() => {
          expect(
            screen.getByRole("button", { name: "Stop recording voice input" })
          ).toBeInTheDocument();
        });

        fireEvent.click(
          screen.getByRole("button", { name: "Stop recording voice input" })
        );

        await waitFor(() => {
          expect(
            screen.getByText(
              "Voice transcription timed out. Try a shorter recording."
            )
          ).toBeInTheDocument();
        });
        expect(
          screen.getByRole("button", { name: "Start voice input" })
        ).not.toBeDisabled();
        expect(onChange).not.toHaveBeenCalled();
      } finally {
        setTimeoutSpy.mockRestore();
      }
    });

    it("shows transcription errors without changing the draft", async () => {
      installAudioRecordingMocks();
      vi.mocked(authFetch).mockResolvedValue(
        new Response(JSON.stringify({ error: "Voice budget exhausted" }), {
          status: 502,
          headers: { "Content-Type": "application/json" },
        })
      );
      const onChange = vi.fn();

      render(<ChatInput {...defaultProps} value="" onChange={onChange} />);

      fireEvent.click(
        screen.getByRole("button", { name: "Start voice input" })
      );

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: "Stop recording voice input" })
        ).toBeInTheDocument();
      });

      fireEvent.click(
        screen.getByRole("button", { name: "Stop recording voice input" })
      );

      expect(
        await screen.findByText("Voice budget exhausted")
      ).toBeInTheDocument();
      expect(onChange).not.toHaveBeenCalled();
    });

    it("shows voice upload rate-limit messages without changing the draft", async () => {
      installAudioRecordingMocks();
      vi.mocked(authFetch).mockResolvedValue(
        new Response(
          JSON.stringify({
            code: "RATE_LIMITED",
            message:
              "Guest rate limit exceeded. Try again later or sign in for higher limits.",
          }),
          {
            status: 429,
            headers: { "Content-Type": "application/json" },
          }
        )
      );
      const onChange = vi.fn();

      render(<ChatInput {...defaultProps} value="" onChange={onChange} />);

      fireEvent.click(
        screen.getByRole("button", { name: "Start voice input" })
      );

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: "Stop recording voice input" })
        ).toBeInTheDocument();
      });

      fireEvent.click(
        screen.getByRole("button", { name: "Stop recording voice input" })
      );

      expect(
        await screen.findByText(
          "Guest rate limit exceeded. Try again later or sign in for higher limits."
        )
      ).toBeInTheDocument();
      expect(onChange).not.toHaveBeenCalled();
    });

    it("shows wallet voice concurrency errors with friendly copy", async () => {
      installAudioRecordingMocks();
      vi.mocked(authFetch).mockResolvedValue(
        new Response(
          JSON.stringify({ code: "voice_transcription_in_progress" }),
          {
            status: 429,
            headers: { "Content-Type": "application/json" },
          }
        )
      );
      const onChange = vi.fn();

      render(<ChatInput {...defaultProps} value="" onChange={onChange} />);

      fireEvent.click(
        screen.getByRole("button", { name: "Start voice input" })
      );

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: "Stop recording voice input" })
        ).toBeInTheDocument();
      });

      fireEvent.click(
        screen.getByRole("button", { name: "Stop recording voice input" })
      );

      expect(
        await screen.findByText(
          "Another voice message is still processing. Try again in a moment."
        )
      ).toBeInTheDocument();
      expect(onChange).not.toHaveBeenCalled();
    });

    it("retries the recorded audio when Try again is clicked after a concurrency 429", async () => {
      installAudioRecordingMocks();
      vi.mocked(authFetch)
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ code: "voice_transcription_in_progress" }),
            {
              status: 429,
              headers: { "Content-Type": "application/json" },
            }
          )
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ text: "Retried audio transcript" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
        );
      const onChange = vi.fn();

      render(<ChatInput {...defaultProps} value="" onChange={onChange} />);

      fireEvent.click(
        screen.getByRole("button", { name: "Start voice input" })
      );
      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: "Stop recording voice input" })
        ).toBeInTheDocument();
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Stop recording voice input" })
      );

      const retryButton = await screen.findByRole("button", {
        name: "Try again",
      });
      fireEvent.click(retryButton);

      await waitFor(() => {
        expect(onChange).toHaveBeenCalledWith("Retried audio transcript");
      });
      expect(vi.mocked(authFetch)).toHaveBeenCalledTimes(2);
    });

    it("handles daily voice budget exhaustion (user_rate_limit with retryAfter) separately from concurrency errors", async () => {
      installAudioRecordingMocks();
      vi.mocked(authFetch).mockResolvedValue(
        new Response(
          JSON.stringify({
            ok: false,
            code: "user_rate_limit",
            error: "You've used today's voice budget.",
            retryAfter: 3_600_000,
          }),
          {
            status: 429,
            headers: { "Content-Type": "application/json" },
          }
        )
      );
      const onChange = vi.fn();

      render(<ChatInput {...defaultProps} value="" onChange={onChange} />);

      fireEvent.click(
        screen.getByRole("button", { name: "Start voice input" })
      );

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: "Stop recording voice input" })
        ).toBeInTheDocument();
      });

      fireEvent.click(
        screen.getByRole("button", { name: "Stop recording voice input" })
      );

      expect(
        await screen.findByText("Out of MCPJam credits")
      ).toBeInTheDocument();
      expect(
        screen.getByText(/You've used today's voice budget\..*Try again in 1h/i)
      ).toBeInTheDocument();
      expect(
        screen.queryByText(/Another voice message is still processing/i)
      ).not.toBeInTheDocument();
      expect(screen.queryByText(/Try again in 30s/i)).not.toBeInTheDocument();
      expect(onChange).not.toHaveBeenCalled();
    });
  });

  describe("model selection", () => {
    it("calls onModelChange when model is changed", () => {
      const onModelChange = vi.fn();
      render(<ChatInput {...defaultProps} onModelChange={onModelChange} />);

      fireEvent.click(screen.getByTestId("model-selector"));

      expect(onModelChange).toHaveBeenCalled();
    });
  });

  describe("host style selector", () => {
    it("shows the Claude/ChatGPT pill selector in the options menu when enabled", () => {
      render(
        <ChatInput
          {...defaultProps}
          showHostStyleSelector={true}
          hostStyle="claude"
          onHostStyleChange={vi.fn()}
        />
      );

      fireEvent.click(screen.getByRole("button", { name: "Options" }));

      expect(screen.getByText("Client Style")).toBeInTheDocument();
      expect(
        screen.getByRole("radio", { name: "ChatGPT" })
      ).toBeInTheDocument();
      expect(screen.getByRole("radio", { name: "Claude" })).toBeInTheDocument();
    });

    it("calls onHostStyleChange when the host style pill is changed", () => {
      const onHostStyleChange = vi.fn();

      render(
        <ChatInput
          {...defaultProps}
          showHostStyleSelector={true}
          hostStyle="claude"
          onHostStyleChange={onHostStyleChange}
        />
      );

      fireEvent.click(screen.getByRole("button", { name: "Options" }));
      fireEvent.click(screen.getByRole("radio", { name: "ChatGPT" }));

      expect(onHostStyleChange).toHaveBeenCalledWith("chatgpt");
    });

    it("renders the host style section after tool approval at the bottom of the menu", () => {
      render(
        <ChatInput
          {...defaultProps}
          showHostStyleSelector={true}
          hostStyle="claude"
          onHostStyleChange={vi.fn()}
        />
      );

      fireEvent.click(screen.getByRole("button", { name: "Options" }));

      const toolApproval = screen.getByText("Tool Approval");
      const hostStyle = screen.getByText("Client Style");

      expect(
        toolApproval.compareDocumentPosition(hostStyle) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).not.toBe(0);
    });

    it("keeps the host style selector out of the options menu by default", () => {
      render(
        <ChatInput
          {...defaultProps}
          hostStyle="claude"
          onHostStyleChange={vi.fn()}
        />
      );

      fireEvent.click(screen.getByRole("button", { name: "Options" }));

      expect(screen.queryByText("Client Style")).not.toBeInTheDocument();
      expect(
        screen.queryByRole("radio", { name: "ChatGPT" })
      ).not.toBeInTheDocument();
    });
  });

  describe("MCP prompt results", () => {
    it("renders MCP prompt cards when results exist", () => {
      const mcpPromptResults = [
        {
          promptName: "test-prompt",
          result: "test result",
          serverName: "server",
        },
      ];

      render(
        <ChatInput
          {...defaultProps}
          mcpPromptResults={mcpPromptResults as any}
        />
      );

      expect(screen.getByTestId("mcp-prompt-card")).toBeInTheDocument();
    });

    it("removes prompt result when card is dismissed", () => {
      const onChangeMcpPromptResults = vi.fn();
      const mcpPromptResults = [
        {
          promptName: "test-prompt",
          result: "test result",
          serverName: "server",
        },
      ];

      render(
        <ChatInput
          {...defaultProps}
          mcpPromptResults={mcpPromptResults as any}
          onChangeMcpPromptResults={onChangeMcpPromptResults}
        />
      );

      fireEvent.click(screen.getByTestId("mcp-prompt-card"));

      expect(onChangeMcpPromptResults).toHaveBeenCalledWith([]);
    });

    it("enables submit when MCP prompts exist even without text", () => {
      const mcpPromptResults = [
        {
          promptName: "test-prompt",
          result: "test result",
          serverName: "server",
        },
      ];

      render(
        <ChatInput
          {...defaultProps}
          value=""
          mcpPromptResults={mcpPromptResults as any}
        />
      );

      const buttons = screen.getAllByRole("button");
      const submitButton = buttons.find(
        (btn) => btn.querySelector("svg.lucide-arrow-up") !== null
      );
      if (submitButton) {
        expect(submitButton).not.toBeDisabled();
      }
    });

    it("keeps submit enabled in minimal mode when prompt results exist", () => {
      const mcpPromptResults = [
        {
          promptName: "test-prompt",
          result: "test result",
          serverName: "server",
        },
      ];

      render(
        <ChatInput
          {...defaultProps}
          value=""
          minimalMode={true}
          mcpPromptResults={mcpPromptResults as any}
        />
      );

      const buttons = screen.getAllByRole("button");
      const submitButton = buttons.find(
        (btn) => btn.querySelector("svg.lucide-arrow-up") !== null
      );
      if (submitButton) {
        expect(submitButton).not.toBeDisabled();
      }
    });
  });

  describe("keyboard handling", () => {
    it("submits on Enter without Shift", () => {
      const onSubmit = vi.fn((e) => e.preventDefault());
      render(<ChatInput {...defaultProps} value="Hello" onSubmit={onSubmit} />);

      const textarea = screen.getByPlaceholderText("Type your message...");
      fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

      // Form submission is triggered via requestSubmit
      // The actual submission behavior depends on the form
    });

    it("does not submit on Shift+Enter", () => {
      const onSubmit = vi.fn((e) => e.preventDefault());
      render(<ChatInput {...defaultProps} value="Hello" onSubmit={onSubmit} />);

      const textarea = screen.getByPlaceholderText("Type your message...");
      fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });

      // Shift+Enter should not trigger submission
    });
  });

  describe("token usage", () => {
    it("renders context component with token usage", () => {
      render(
        <ChatInput
          {...defaultProps}
          hasMessages={true}
          tokenUsage={{
            inputTokens: 100,
            outputTokens: 50,
            totalTokens: 150,
          }}
        />
      );

      expect(screen.getByTestId("context")).toBeInTheDocument();
    });
  });

  describe("reasoning effort chip", () => {
    const effortProps = {
      reasoningEffortLevels: ["low", "high"] as const,
      reasoningEffort: "high" as const,
      onReasoningEffortChange: vi.fn(),
    };

    it("shows beside the model picker", () => {
      render(<ChatInput {...defaultProps} {...effortProps} />);
      expect(screen.getByTestId("effort-control-trigger")).toBeInTheDocument();
    });

    it("hides in compare mode with multiple models picked", () => {
      render(
        <ChatInput
          {...defaultProps}
          {...effortProps}
          multiModelEnabled
          selectedModels={[
            defaultModel,
            { ...defaultModel, id: "gpt-5" },
            { ...defaultModel, id: "gpt-6" },
          ]}
        />,
      );
      expect(
        screen.queryByTestId("effort-control-trigger"),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId("model-selector")).toBeInTheDocument();
    });

    it("hides in compare mode with one model picked", () => {
      render(
        <ChatInput
          {...defaultProps}
          {...effortProps}
          multiModelEnabled
          selectedModels={[defaultModel]}
        />,
      );
      expect(
        screen.queryByTestId("effort-control-trigger"),
      ).not.toBeInTheDocument();
    });
  });

  describe("minimal mode", () => {
    it("hides plus dropdown, model selector, and context in minimal mode", () => {
      render(<ChatInput {...defaultProps} minimalMode={true} />);

      expect(screen.getByTestId("prompts-popover")).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Options" })
      ).not.toBeInTheDocument();
      expect(screen.queryByTestId("model-selector")).not.toBeInTheDocument();
      expect(
        screen.queryByTestId("system-prompt-selector")
      ).not.toBeInTheDocument();
    });

    it("hides context usage UI in minimal mode", () => {
      render(
        <ChatInput
          {...defaultProps}
          minimalMode={true}
          hasMessages={true}
          tokenUsage={{
            inputTokens: 100,
            outputTokens: 50,
            totalTokens: 150,
          }}
        />
      );

      expect(screen.queryByTestId("context")).not.toBeInTheDocument();
      expect(screen.queryByTestId("context-trigger")).not.toBeInTheDocument();
    });
  });

  describe("servers popover (connectivity is the source of truth)", () => {
    const serverConfigs = {
      connectedSrv: {
        name: "connectedSrv",
        config: { url: "http://localhost/connected" },
        connectionStatus: "connected",
      },
      downSrv: {
        name: "downSrv",
        config: { url: "http://localhost/down" },
        connectionStatus: "disconnected",
      },
    } as any;

    it("toggling a connected server OFF disconnects it", () => {
      const onDisconnectServer = vi.fn();
      const onServerToggle = vi.fn();
      render(
        <ChatInput
          {...defaultProps}
          allServerConfigs={serverConfigs}
          selectedServers={["connectedSrv"]}
          onDisconnectServer={onDisconnectServer}
          onReconnectServer={vi.fn()}
          onServerToggle={onServerToggle}
        />
      );

      fireEvent.click(screen.getByRole("button", { name: "Options" }));

      // The connected server renders an "on" Switch; flipping it disconnects.
      const toggles = screen.getAllByRole("switch");
      fireEvent.click(toggles[0]);

      expect(onDisconnectServer).toHaveBeenCalledWith("connectedSrv");
      // Selection is derived from connectivity now — no manual toggle write.
      expect(onServerToggle).not.toHaveBeenCalled();
    });

    it("lists servers by plain name with no App launcher menus", () => {
      const launcher = vi.fn(() => <button type="button">Open App</button>);
      render(
        <ChatInput
          {...defaultProps}
          allServerConfigs={serverConfigs}
          selectedServers={["connectedSrv"]}
          onDisconnectServer={vi.fn()}
          onReconnectServer={vi.fn()}
          // A stale caller passing the removed prop renders nothing extra.
          {...({ serverNameMenus: { connectedSrv: launcher } } as object)}
        />
      );

      fireEvent.click(screen.getByRole("button", { name: "Options" }));

      expect(screen.getByText("connectedSrv")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Open App" })).toBeNull();
      expect(launcher).not.toHaveBeenCalled();
    });

    it("clicking Connect on a disconnected server reconnects it without writing selection", () => {
      const onReconnectServer = vi.fn().mockResolvedValue(undefined);
      const onServerToggle = vi.fn();
      render(
        <ChatInput
          {...defaultProps}
          allServerConfigs={serverConfigs}
          selectedServers={["connectedSrv"]}
          onDisconnectServer={vi.fn()}
          onReconnectServer={onReconnectServer}
          onServerToggle={onServerToggle}
        />
      );

      fireEvent.click(screen.getByRole("button", { name: "Options" }));
      fireEvent.click(screen.getByRole("button", { name: "Connect" }));

      expect(onReconnectServer).toHaveBeenCalledWith("downSrv");
      expect(onServerToggle).not.toHaveBeenCalled();
    });
  });

  describe("plugin servers (normal chat)", () => {
    const pluginServers = [
      { serverId: "srv_bits", name: "bits-cad", pluginLabel: "Bits & Bolts" },
    ];

    it("shows a plugin's server as on, labelled with the plugin, and not toggleable", () => {
      const onServerToggle = vi.fn();
      const onDisconnectServer = vi.fn();
      render(
        <ChatInput
          {...defaultProps}
          pluginServers={pluginServers}
          onServerToggle={onServerToggle}
          onDisconnectServer={onDisconnectServer}
        />
      );

      fireEvent.click(screen.getByRole("button", { name: "Options" }));

      const row = screen.getByTestId("composer-plugin-server-row");
      expect(row).toHaveTextContent("bits-cad");
      expect(row).toHaveTextContent("Bits & Bolts");
      const toggle = screen.getByRole("switch", {
        name: "bits-cad is added by Bits & Bolts",
      });
      expect(toggle).toBeChecked();
      expect(toggle).toBeDisabled();

      fireEvent.click(toggle);
      expect(onServerToggle).not.toHaveBeenCalled();
      expect(onDisconnectServer).not.toHaveBeenCalled();
    });

    it("lists no plugin rows in environment mode", () => {
      render(
        <ChatInput
          {...defaultProps}
          environmentServers={[
            { serverId: "srv_a", name: "bart", enabled: true, source: null },
          ]}
          onEnvironmentServerToggle={vi.fn()}
          pluginServers={pluginServers}
        />
      );

      fireEvent.click(screen.getByRole("button", { name: "Options" }));

      expect(
        screen.queryByTestId("composer-plugin-server-row")
      ).not.toBeInTheDocument();
    });
  });

  describe("environment servers (environment mode)", () => {
    const environmentServers = [
      { serverId: "srv_a", name: "bart", enabled: true, source: "host_or_group" },
      { serverId: "srv_b", name: "excalidraw", enabled: true, source: "plugin" },
      { serverId: "srv_c", name: "stateless", enabled: false, source: null },
    ];

    it("replaces the ad-hoc connection rows with the environment's servers", () => {
      // Ad-hoc props are ALSO passed, as a caller bug would: the environment
      // section must win outright — no Connect, no Add server.
      render(
        <ChatInput
          {...defaultProps}
          environmentServers={environmentServers}
          onEnvironmentServerToggle={vi.fn()}
          allServerConfigs={
            {
              adhoc: {
                name: "adhoc",
                config: { url: "http://localhost/x" },
                connectionStatus: "disconnected",
              },
            } as any
          }
          onDisconnectServer={vi.fn()}
          onReconnectServer={vi.fn()}
          onAddServer={vi.fn()}
        />
      );

      fireEvent.click(screen.getByRole("button", { name: "Options" }));

      expect(screen.getByText("Environment servers")).toBeInTheDocument();
      expect(
        screen.getByText("Connected automatically on every message.")
      ).toBeInTheDocument();
      expect(screen.getByText("bart")).toBeInTheDocument();
      expect(screen.getByText("excalidraw")).toBeInTheDocument();
      expect(screen.getByText("stateless")).toBeInTheDocument();
      expect(screen.queryByText("adhoc")).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Connect" })
      ).not.toBeInTheDocument();
      expect(screen.queryByText("Add server")).not.toBeInTheDocument();
    });

    it("toggling a row reports the per-turn override, not a disconnect", () => {
      const onEnvironmentServerToggle = vi.fn();
      const onDisconnectServer = vi.fn();
      render(
        <ChatInput
          {...defaultProps}
          environmentServers={environmentServers}
          onEnvironmentServerToggle={onEnvironmentServerToggle}
          onDisconnectServer={onDisconnectServer}
        />
      );

      fireEvent.click(screen.getByRole("button", { name: "Options" }));

      fireEvent.click(screen.getByRole("switch", { name: "Include bart" }));
      expect(onEnvironmentServerToggle).toHaveBeenCalledWith("srv_a", false);

      fireEvent.click(
        screen.getByRole("switch", { name: "Include stateless" })
      );
      expect(onEnvironmentServerToggle).toHaveBeenCalledWith("srv_c", true);

      expect(onDisconnectServer).not.toHaveBeenCalled();
    });

    it("shows Modified + reset only while a per-turn override exists", () => {
      const onResetEnvironmentServers = vi.fn();
      const { rerender } = render(
        <ChatInput
          {...defaultProps}
          environmentServers={environmentServers}
          onEnvironmentServerToggle={vi.fn()}
          environmentServersOverridden={false}
          onResetEnvironmentServers={onResetEnvironmentServers}
        />
      );

      fireEvent.click(screen.getByRole("button", { name: "Options" }));
      expect(screen.queryByText("Modified")).not.toBeInTheDocument();

      rerender(
        <ChatInput
          {...defaultProps}
          environmentServers={environmentServers}
          onEnvironmentServerToggle={vi.fn()}
          environmentServersOverridden={true}
          onResetEnvironmentServers={onResetEnvironmentServers}
        />
      );

      expect(screen.getByText("Modified")).toBeInTheDocument();
      fireEvent.click(
        screen.getByRole("button", { name: "Reset to environment" })
      );
      expect(onResetEnvironmentServers).toHaveBeenCalled();
    });

    it("locks the toggles and reset while a turn is streaming", () => {
      const onEnvironmentServerToggle = vi.fn();
      render(
        <ChatInput
          {...defaultProps}
          isLoading={true}
          environmentServers={environmentServers}
          onEnvironmentServerToggle={onEnvironmentServerToggle}
          environmentServersOverridden={true}
          onResetEnvironmentServers={vi.fn()}
        />
      );

      fireEvent.click(screen.getByRole("button", { name: "Options" }));

      // Same guard the header section applied before these controls moved
      // here: the in-flight turn keeps its resolved set, so a mid-stream
      // flip would change NEXT turn while appearing to change this one.
      expect(screen.getByRole("switch", { name: "Include bart" })).toBeDisabled();
      expect(
        screen.getByRole("button", { name: "Reset to environment" })
      ).toBeDisabled();
      fireEvent.click(screen.getByRole("switch", { name: "Include bart" }));
      expect(onEnvironmentServerToggle).not.toHaveBeenCalled();
    });

    it("shows no server section at all for an environment with zero servers", () => {
      render(
        <ChatInput
          {...defaultProps}
          environmentServers={[]}
          onEnvironmentServerToggle={vi.fn()}
          onAddServer={vi.fn()}
        />
      );

      fireEvent.click(screen.getByRole("button", { name: "Options" }));

      expect(screen.queryByText("Environment servers")).not.toBeInTheDocument();
      expect(screen.queryByText("Servers")).not.toBeInTheDocument();
      expect(screen.queryByText("Add server")).not.toBeInTheDocument();
    });

    it("keeps Modified + reset visible when an overridden environment resolves to zero servers", () => {
      // An override survives live edits of the environment, so an environment
      // edited down to zero servers can still carry one — and a retained id
      // can still run if it's an authorized project server. The section must
      // stay so the override is visible and resettable.
      const onResetEnvironmentServers = vi.fn();
      render(
        <ChatInput
          {...defaultProps}
          environmentServers={[]}
          onEnvironmentServerToggle={vi.fn()}
          environmentServersOverridden={true}
          onResetEnvironmentServers={onResetEnvironmentServers}
        />
      );

      fireEvent.click(screen.getByRole("button", { name: "Options" }));

      expect(screen.getByText("Environment servers")).toBeInTheDocument();
      expect(screen.getByText("Modified")).toBeInTheDocument();
      fireEvent.click(
        screen.getByRole("button", { name: "Reset to environment" })
      );
      expect(onResetEnvironmentServers).toHaveBeenCalled();
    });

    it("filters servers in the + menu and resets search when closed", () => {
      const serverConfigs = {
        alpha: {
          name: "alpha",
          config: { url: "https://alpha.example/mcp" },
          connectionStatus: "connected",
          lastConnectionTime: new Date(0),
          retryCount: 0,
        },
        beta: {
          name: "beta",
          config: { url: "https://beta.example/mcp" },
          connectionStatus: "disconnected",
          lastConnectionTime: new Date(0),
          retryCount: 0,
        },
      } as unknown as Record<string, ServerWithName>;

      render(
        <ChatInput
          {...defaultProps}
          allServerConfigs={serverConfigs}
          onDisconnectServer={vi.fn()}
          onReconnectServer={vi.fn().mockResolvedValue(undefined)}
          onChangeFileAttachments={vi.fn()}
        />
      );

      fireEvent.click(screen.getByRole("button", { name: "Options" }));
      const search = screen.getByRole("searchbox", { name: "Search servers…" });

      fireEvent.change(search, { target: { value: "bet" } });
      expect(screen.queryByText("alpha")).not.toBeInTheDocument();
      expect(screen.getByText("beta")).toBeInTheDocument();

      fireEvent.change(search, { target: { value: "missing" } });
      expect(
        screen.getByText("No servers match your search.")
      ).toBeInTheDocument();

      // Closing via a menu action also resets the search query.
      fireEvent.click(screen.getByRole("button", { name: "Attach files" }));
      fireEvent.click(screen.getByRole("button", { name: "Options" }));
      expect(screen.getByText("alpha")).toBeInTheDocument();
      expect(screen.getByText("beta")).toBeInTheDocument();
    });

    it("filters environment servers in the + menu", () => {
      render(
        <ChatInput
          {...defaultProps}
          environmentServers={environmentServers}
          onEnvironmentServerToggle={vi.fn()}
        />
      );

      fireEvent.click(screen.getByRole("button", { name: "Options" }));
      const search = screen.getByRole("searchbox", { name: "Search servers…" });

      fireEvent.change(search, { target: { value: "excal" } });
      expect(screen.queryByText("bart")).not.toBeInTheDocument();
      expect(screen.getByText("excalidraw")).toBeInTheDocument();
    });
  });

  /**
   * BB-183 — Up/Down through what you already sent. The composer owns the key
   * handling; `input-history.ts` owns the walk and is unit-tested beside it.
   * What can only be checked here is that the keys reach it, that a modifier
   * or a multi-line caret keeps them away from it, and that the recalled text
   * leaves through `onChange` like any other edit.
   */
  describe("input history", () => {
    const history = ["most recent", "older one"];

    const renderWithHistory = (props: Record<string, unknown> = {}) => {
      const onChange = vi.fn();
      const view = render(
        <ChatInput {...defaultProps} onChange={onChange} inputHistory={history} {...props} />
      );
      return { onChange, view };
    };

    const textarea = () => screen.getByPlaceholderText("Type your message...");

    it("recalls the most recent message on ArrowUp", () => {
      const { onChange } = renderWithHistory();

      fireEvent.keyDown(textarea(), { key: "ArrowUp" });

      expect(onChange).toHaveBeenCalledWith("most recent");
    });

    it("walks further back on a second ArrowUp", () => {
      // The composer is controlled, so the caller echoes the recalled value
      // back in — exactly as `ChatTabV2` does through `setInput`.
      const onChange = vi.fn();
      const { rerender } = render(
        <ChatInput {...defaultProps} onChange={onChange} inputHistory={history} />
      );
      fireEvent.keyDown(textarea(), { key: "ArrowUp" });
      rerender(
        <ChatInput
          {...defaultProps}
          value="most recent"
          onChange={onChange}
          inputHistory={history}
        />
      );

      fireEvent.keyDown(textarea(), { key: "ArrowUp" });

      expect(onChange).toHaveBeenLastCalledWith("older one");
    });

    it("gives the half-written draft back on the way down", () => {
      const onChange = vi.fn();
      const { rerender } = render(
        <ChatInput
          {...defaultProps}
          value="half written"
          onChange={onChange}
          inputHistory={history}
        />
      );
      fireEvent.keyDown(textarea(), { key: "ArrowUp" });
      rerender(
        <ChatInput
          {...defaultProps}
          value="most recent"
          onChange={onChange}
          inputHistory={history}
        />
      );

      fireEvent.keyDown(textarea(), { key: "ArrowDown" });

      expect(onChange).toHaveBeenLastCalledWith("half written");
    });

    it("leaves the arrows alone with no history behind the composer", () => {
      const onChange = vi.fn();
      render(<ChatInput {...defaultProps} onChange={onChange} />);

      fireEvent.keyDown(textarea(), { key: "ArrowUp" });

      expect(onChange).not.toHaveBeenCalled();
    });

    it("leaves the arrows to the caret inside a multi-line draft", () => {
      // Otherwise a long draft could not be edited at all — you could never
      // reach its first line to fix a word.
      const { onChange } = renderWithHistory({ value: "one\ntwo" });
      const field = textarea() as HTMLTextAreaElement;
      field.setSelectionRange(7, 7);

      fireEvent.keyDown(field, { key: "ArrowUp" });

      expect(onChange).not.toHaveBeenCalled();
    });

    it("stays out of the way while the composer is disabled", () => {
      const { onChange } = renderWithHistory({ disabled: true });

      fireEvent.keyDown(textarea(), { key: "ArrowUp" });

      expect(onChange).not.toHaveBeenCalled();
    });

    it("does not overwrite the draft hidden behind a recording", async () => {
      // Mid-recording the box shows "Listening..." while `value` holds the
      // draft underneath. A recall there would replace something the user
      // cannot see, and the textarea's own onChange already refuses to write
      // in this state.
      installAudioRecordingMocks();
      const onChange = vi.fn();
      render(
        <ChatInput
          {...defaultProps}
          value="the hidden draft"
          onChange={onChange}
          inputHistory={history}
        />
      );

      fireEvent.click(
        screen.getByRole("button", { name: "Start voice input" })
      );
      await waitFor(() => {
        expect(screen.getByDisplayValue("Listening...")).toBeInTheDocument();
      });

      fireEvent.keyDown(screen.getByDisplayValue("Listening..."), {
        key: "ArrowUp",
      });

      expect(onChange).not.toHaveBeenCalled();
    });

    it("does not hijack Shift+ArrowUp, which selects", () => {
      const { onChange } = renderWithHistory();

      fireEvent.keyDown(textarea(), { key: "ArrowUp", shiftKey: true });

      expect(onChange).not.toHaveBeenCalled();
    });
  });
  describe("extension form card", () => {
    const mentions = {
      scope: "scope",
      workspaceId: "chat-a",
      search: vi.fn(async () => []),
      select: vi.fn(),
    };
    afterEach(() => __resetComposerFormStore());

    it("hides the composer while a form is pending and restores the draft", () => {
      const view = render(
        <ChatInput {...defaultProps} value="my draft" mentions={mentions} />
      );
      const region = screen.getByTestId("composer-form-region");
      expect(region).not.toBeVisible();
      expect(screen.getByDisplayValue("my draft")).toBeVisible();
      // The slot exists before any form arrives, so the card never flashes
      // as a modal first.
      expect(useComposerFormStore.getState().slots).toHaveLength(1);

      let releaseFirst!: () => void;
      act(() => {
        releaseFirst = registerComposerForm({
          id: "one",
          workspaceId: "chat-a",
          serverName: "Parts Library",
          cancel: vi.fn(),
        });
        registerComposerForm({
          id: "two",
          workspaceId: "chat-a",
          serverName: "Bits Local",
          cancel: vi.fn(),
        });
        registerComposerForm({
          id: "elsewhere",
          workspaceId: "chat-b",
          serverName: "Other Chat",
          cancel: vi.fn(),
        });
      });
      expect(region).toBeVisible();
      expect(screen.getByDisplayValue("my draft")).not.toBeVisible();
      const status = screen.getByTestId("composer-form-status");
      expect(status).toHaveTextContent("Parts Library requests information");
      expect(status).toHaveTextContent("Bits Local requests information");
      expect(status).toHaveTextContent("Waiting for your answer · 1 more waiting");
      expect(status).not.toHaveTextContent("Other Chat");

      act(() => releaseFirst());
      expect(status).toHaveTextContent("Waiting for your answer");
      expect(status).not.toHaveTextContent("more waiting");
      act(() => __resetComposerFormStore());
      view.rerender(
        <ChatInput {...defaultProps} value="my draft" mentions={mentions} />
      );
      expect(screen.getByDisplayValue("my draft")).toBeVisible();
    });

    it("takes forms in the composer with mentions off", () => {
      // Mentions are off by default for the ChatGPT client; forms are not.
      render(
        <ChatInput {...defaultProps} value="my draft" formWorkspaceId="chat-a" />
      );
      const region = screen.getByTestId("composer-form-region");
      const slots = useComposerFormStore.getState().slots;
      expect(slots).toHaveLength(1);
      expect(slots[0]!.workspaceId).toBe("chat-a");
      // The card is portaled into the composer, never a modal fallback.
      expect(region.contains(slots[0]!.element)).toBe(true);
      act(() => {
        registerComposerForm({
          id: "one",
          workspaceId: "chat-a",
          serverName: "Parts Library",
          cancel: vi.fn(),
        });
      });
      expect(region).toBeVisible();
      expect(screen.getByDisplayValue("my draft")).not.toBeVisible();
    });

    it("renders no form region without an extension workspace", () => {
      render(<ChatInput {...defaultProps} />);
      expect(screen.queryByTestId("composer-form-region")).toBeNull();
    });
  });
  describe("two-step mentions", () => {
    const plugin = { serverId: "bits", name: "Bits & Bolts Local" };
    const item = {
      serverId: "bits",
      toolName: "find_parts",
      item: {
        type: "resource" as const,
        resourceUri: "fixture://cap",
        title: "Joystick cap",
      },
    };
    function Stateful({ select }: { select: ReturnType<typeof vi.fn> }) {
      const [value, setValue] = useState("");
      return (
        <ChatInput
          {...defaultProps}
          value={value}
          onChange={setValue}
          mentions={{
            scope: "composer",
            workspaceId: "chat-a",
            plugins: vi.fn(async () => [plugin]),
            search: vi.fn(async () => [item]),
            select,
          }}
        />
      );
    }
    const type = (text: string) => {
      const box = screen.getByRole("textbox");
      fireEvent.change(box, { target: { value: text } });
    };
    const mention = () => promptsPopover.props?.mentions;

    it("picks a plugin, then searches it with spaces until a result is picked", () => {
      const select = vi.fn();
      render(<Stateful select={select} />);
      type("Check @bi");
      expect(mention()).toMatchObject({
        token: { start: 6, end: 9, query: "bi" },
        scopedTo: null,
      });
      act(() => mention().onPickPlugin(plugin, mention().token));
      expect(screen.getByRole("textbox")).toHaveValue("Check @");
      expect(screen.getByTestId("mention-plugin-pill")).toHaveTextContent(
        "Bits & Bolts Local",
      );
      type("Check @joystick cap");
      expect(mention()).toMatchObject({
        token: { start: 6, end: 19, query: "joystick cap" },
        scopedTo: plugin,
      });
      act(() => mention().composer.select(item, mention().token));
      expect(select).toHaveBeenCalledWith(item, {
        start: 6,
        end: 19,
        query: "joystick cap",
      });
      expect(screen.getByRole("textbox")).toHaveValue("Check ");
      expect(screen.queryByTestId("mention-plugin-pill")).toBeNull();
      expect(mention()).toBeUndefined();
    });

    it("Escape leaves the scoped search and keeps the typed text", () => {
      render(<Stateful select={vi.fn()} />);
      type("@pa");
      act(() => mention().onPickPlugin(plugin, mention().token));
      type("@part");
      fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
      expect(screen.getByRole("textbox")).toHaveValue("@part");
      expect(screen.queryByTestId("mention-plugin-pill")).toBeNull();
      expect(mention()).toBeUndefined();
    });
  });
  describe("App context chips", () => {
    it("shows one Context chip per App, removed as a group", async () => {
      const removeAll = vi.fn();
      const removeRow = vi.fn();
      const parts = {
        id: "parts-app",
        title: "Parts",
        serverName: "Bits & Bolts",
        removeAll,
      };
      render(
        <ChatInput
          {...defaultProps}
          contextAttachments={[
            { id: "mention:0", title: "Joystick cap", description: "Bits" },
            {
              id: "a",
              title: "Current view",
              group: parts,
              block: { kind: "text", detail: "Inspecting in mm." },
              remove: removeRow,
            },
            {
              id: "b",
              title: "Joystick reference",
              group: parts,
              block: { kind: "resource_link", detail: "mcp://parts/joystick" },
              remove: vi.fn(),
            },
            {
              id: "c",
              title: "View",
              group: { id: "viewer", title: "Viewer" },
              block: { kind: "image", format: "PNG" },
              remove: vi.fn(),
            },
          ]}
        />
      );
      expect(screen.getAllByTestId("context-group-chip")).toHaveLength(2);
      // Mentions keep their own chip.
      expect(screen.getByText("Joystick cap")).toBeInTheDocument();
      expect(screen.queryByText("Current view")).toBeNull();
      fireEvent.click(
        screen.getByRole("button", { name: "Parts context, 2 items" })
      );
      expect(await screen.findByText("Current view")).toBeInTheDocument();
      expect(screen.getByText("Inspecting in mm.")).toBeInTheDocument();
      expect(screen.getByText("mcp://parts/joystick")).toBeInTheDocument();
      // Rows have no × of their own, even when one is supplied.
      expect(
        screen.queryByRole("button", { name: "Remove Current view" }),
      ).toBeNull();
      expect(removeRow).not.toHaveBeenCalled();
      fireEvent.click(
        screen.getByRole("button", { name: "Remove all Parts context" })
      );
      expect(removeAll).toHaveBeenCalledTimes(1);
    });
  });
  describe("a pick that resolves after a send", () => {
    // The popover and the skill card call back after their fetch, with the
    // callback from the render where it started. A send can clear the
    // composer in between.
    const item = (name: string) => ({ name });
    const renderLate = (overrides: Record<string, unknown>, caret?: number) => {
      const onChange = vi.fn();
      const props = { ...defaultProps, onChange, ...overrides };
      const view = render(<ChatInput {...props} />);
      // The picker opened at the "/" the user just typed.
      const field = screen.getByPlaceholderText(
        "Type your message...",
      ) as HTMLTextAreaElement;
      const at = caret ?? props.value.length;
      field.setSelectionRange(at, at);
      fireEvent.keyUp(field);
      return {
        onChange,
        rerender: (next: Record<string, unknown>) =>
          view.rerender(<ChatInput {...props} {...next} />),
      };
    };

    it.each([
      [
        "prompt",
        "onPromptSelected",
        "mcpPromptResults",
        "onChangeMcpPromptResults",
      ],
      ["skill", "onSkillSelected", "skillResults", "onChangeSkillResults"],
    ])(
      "adds a %s to what the composer holds when its fetch finishes",
      (_kind, pick, list, onList) => {
        const setList = vi.fn();
        const { onChange, rerender } = renderLate({
          value: "first /",
          [list]: [item("sent")],
          [onList]: setList,
        });
        const pickLater = promptsPopover.props![pick];

        rerender({ value: "/", [list]: [item("added")] });
        act(() => pickLater(item("picked")));

        const update = setList.mock.calls.at(-1)![0];
        expect(update([item("added")])).toEqual([
          item("added"),
          item("picked"),
        ]);
        expect(onChange).toHaveBeenLastCalledWith("");
      },
    );

    it("removes the slash from the middle of a draft a send shortened", () => {
      const { onChange, rerender } = renderLate({ value: "first / tail" }, 8);
      const pickLater = promptsPopover.props!.onSkillSelected;

      rerender({ value: "/ tail" });
      act(() => pickLater(item("picked")));

      expect(onChange).toHaveBeenLastCalledWith("tail");
    });

    it("leaves a slash the user typed after clearing the draft", () => {
      const { onChange, rerender } = renderLate({ value: "first /" });
      const pickLater = promptsPopover.props!.onSkillSelected;
      const field = screen.getByPlaceholderText("Type your message...");

      fireEvent.change(field, { target: { value: "/" } });
      rerender({ value: "/" });
      onChange.mockClear();
      act(() => pickLater(item("picked")));

      expect(onChange).not.toHaveBeenCalled();
    });

    it("leaves a slash recalled from history alone when the pick lands", () => {
      const { onChange, rerender } = renderLate({
        value: "first /",
        inputHistory: ["/"],
      });
      const pickLater = promptsPopover.props!.onSkillSelected;
      const field = screen.getByPlaceholderText(
        "Type your message...",
      ) as HTMLTextAreaElement;

      field.setSelectionRange(0, 0);
      fireEvent.keyDown(field, { key: "ArrowUp" });
      expect(onChange).toHaveBeenLastCalledWith("/");
      rerender({ value: "/" });
      onChange.mockClear();
      act(() => pickLater(item("picked")));

      expect(onChange).not.toHaveBeenCalled();
    });

    it("removes the slash of a pick that starts after a send shortened the typed draft", () => {
      const { onChange, rerender } = renderLate({ value: "first" });
      const field = screen.getByPlaceholderText(
        "Type your message...",
      ) as HTMLTextAreaElement;

      // Typed while the send of "first" prepares; the send then trims it.
      fireEvent.change(field, { target: { value: "first /" } });
      rerender({ value: "first /" });
      rerender({ value: "/" });
      field.setSelectionRange(1, 1);
      fireEvent.keyUp(field);
      const pickLater = promptsPopover.props!.onSkillSelected;
      onChange.mockClear();
      act(() => pickLater(item("picked")));

      expect(onChange).toHaveBeenLastCalledWith("");
    });

    it("leaves the box alone when the user wrote during the pick and a send trimmed it back", () => {
      const { onChange, rerender } = renderLate({ value: "first /" });
      const pickLater = promptsPopover.props!.onSkillSelected;
      const field = screen.getByPlaceholderText("Type your message...");

      fireEvent.change(field, { target: { value: "first first /" } });
      rerender({ value: "first first /" });
      rerender({ value: "first /" });
      onChange.mockClear();
      act(() => pickLater(item("picked")));

      expect(onChange).not.toHaveBeenCalled();
    });

    it("leaves a slash the user deleted and typed again", () => {
      const { onChange, rerender } = renderLate({ value: "first /" });
      const pickLater = promptsPopover.props!.onSkillSelected;
      const field = screen.getByPlaceholderText("Type your message...");

      fireEvent.change(field, { target: { value: "" } });
      rerender({ value: "" });
      fireEvent.change(field, { target: { value: "first /" } });
      rerender({ value: "first /" });
      onChange.mockClear();
      act(() => pickLater(item("picked")));

      expect(onChange).not.toHaveBeenCalled();
    });

    it.each([
      ["a different draft", "https://example.com/path/"],
      ["a box the send emptied with its slash", ""],
    ])("leaves %s alone when the pick lands", (_case, draft) => {
      const { onChange, rerender } = renderLate({ value: "first /" });
      const pickLater = promptsPopover.props!.onSkillSelected;

      rerender({ value: draft });
      act(() => pickLater(item("picked")));

      expect(onChange).not.toHaveBeenCalled();
    });

    it("updates a skill whose files load after other skills were added", () => {
      const setList = vi.fn();
      const sent = item("sent");
      const { rerender } = renderLate({
        skillResults: [sent],
        onChangeSkillResults: setList,
      });
      const updateLater = skillCards.props.sent!.onUpdate;
      const added = item("added");

      rerender({ skillResults: [sent, added] });
      act(() => updateLater(item("sent with files")));

      const update = setList.mock.calls.at(-1)![0];
      expect(update([sent, added])).toEqual([item("sent with files"), added]);
    });
  });
});
