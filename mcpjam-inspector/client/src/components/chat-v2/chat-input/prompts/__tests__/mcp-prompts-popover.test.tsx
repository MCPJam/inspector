import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ReactElement } from "react";
import {
  act,
  fireEvent,
  render as renderBare,
  screen,
  waitFor,
} from "@testing-library/react";
import { withPageServices } from "@/test/page-services";
import { PromptsPopover } from "../mcp-prompts-popover";

const listPromptsForServersMock = vi.fn();
const listSkillsMock = vi.fn();
const getPrompt = vi.fn();

// The popover asks for prompts and skills through its page's services.
const render = (ui: ReactElement) =>
  renderBare(ui, {
    wrapper: withPageServices({
      servers: {
        listPromptsForServers: (...args) => listPromptsForServersMock(...args),
        getPrompt: (...args) => getPrompt(...args),
      },
      skills: { listSkills: (...args) => listSkillsMock(...args) },
    }),
  });

// Skills section pulls in upload/connect components that are noisy in jsdom
// and aren't relevant to this loop test.
vi.mock("../../skills/skills-popover-section", () => ({
  SkillsPopoverSection: () => null,
}));
vi.mock("../../skills/skill-upload-dialog", () => ({
  SkillUploadDialog: () => null,
}));

const baseProps = {
  anchor: { x: 0, y: 0 },
  onPromptSelected: vi.fn(),
  actionTrigger: null,
  setActionTrigger: vi.fn(),
  value: "",
  caretIndex: 0,
};

describe("PromptsPopover", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listPromptsForServersMock.mockResolvedValue({ prompts: {} });
    listSkillsMock.mockResolvedValue([]);
  });

  it("does not refetch prompts when the parent re-renders with a new array reference but identical contents", async () => {
    const { rerender } = render(
      <PromptsPopover {...baseProps} selectedServers={["excalidraw"]} />,
    );

    await waitFor(() =>
      expect(listPromptsForServersMock).toHaveBeenCalledTimes(1),
    );

    // Simulate the parent re-rendering with a fresh array of identical content
    // (the original symptom: an unmemoized upstream filter producing a new
    // array each render).
    for (let i = 0; i < 5; i++) {
      rerender(
        <PromptsPopover {...baseProps} selectedServers={["excalidraw"]} />,
      );
    }

    // Give any spurious effects a tick to fire.
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(listPromptsForServersMock).toHaveBeenCalledTimes(1);
  });

  it("refetches when the selected server list actually changes", async () => {
    const { rerender } = render(
      <PromptsPopover {...baseProps} selectedServers={["excalidraw"]} />,
    );

    await waitFor(() =>
      expect(listPromptsForServersMock).toHaveBeenCalledTimes(1),
    );

    rerender(
      <PromptsPopover
        {...baseProps}
        selectedServers={["excalidraw", "other"]}
      />,
    );

    await waitFor(() =>
      expect(listPromptsForServersMock).toHaveBeenCalledTimes(2),
    );
  });

  it("requests a prompt once per pick, even when the parent re-renders while it loads", async () => {
    listPromptsForServersMock.mockResolvedValue({
      prompts: { excalidraw: [{ name: "draw", arguments: [] }] },
    });
    let respond!: (result: unknown) => void;
    vi.mocked(getPrompt).mockReturnValue(
      new Promise((resolve) => {
        respond = resolve;
      }) as ReturnType<typeof getPrompt>,
    );
    const atClick = vi.fn();
    const later = vi.fn();
    const props = {
      ...baseProps,
      value: "/",
      caretIndex: 1,
      selectedServers: ["excalidraw"],
    };
    const { rerender } = render(
      <PromptsPopover {...props} onPromptSelected={atClick} />,
    );

    fireEvent.click(await screen.findByText("excalidraw/draw"));
    // The user writes while the prompt loads, so the parent's callback changes.
    rerender(<PromptsPopover {...props} onPromptSelected={later} />);
    await act(async () => respond({ messages: [] }));

    expect(getPrompt).toHaveBeenCalledTimes(1);
    expect(atClick).toHaveBeenCalledTimes(1);
    expect(later).not.toHaveBeenCalled();

    // A new pick of the same prompt is a new request.
    fireEvent.click(screen.getByText("excalidraw/draw"));
    expect(getPrompt).toHaveBeenCalledTimes(2);
  });
});
