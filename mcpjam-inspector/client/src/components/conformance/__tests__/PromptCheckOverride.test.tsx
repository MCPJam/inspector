import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { ServerWithName } from "@/hooks/use-app-state";
import { listPrompts } from "@/lib/apis/mcp-prompts-api";
import type { ConformanceProbes } from "@/shared/conformance-settings";
import { PromptCheckOverride } from "../PromptCheckOverride";

vi.mock("@/lib/apis/mcp-prompts-api", () => ({
  listPrompts: vi
    .fn()
    .mockResolvedValue([
      {
        name: "hello-prompt",
        arguments: [
          { name: "name", description: "Who to greet.", required: true },
          { name: "tone" },
        ],
      },
      { name: "plain-prompt" },
    ]),
}));

// The Raw JSON box is a code editor, which jsdom cannot type in.
vi.mock("@/components/events/SubscribeForm", () => ({
  EventJsonEditor: ({
    label,
    errorId,
    value,
    onChange,
  }: {
    label: string;
    errorId?: string;
    value: string;
    onChange: (value: string) => void;
  }) => (
    <textarea
      aria-label={label}
      aria-describedby={errorId}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));

const server = {
  name: "server",
  connectionStatus: "connected",
} as ServerWithName;

function Editor({ initial = {} }: { initial?: ConformanceProbes }) {
  const [probes, setProbes] = useState<ConformanceProbes>(initial);
  return (
    <>
      <PromptCheckOverride
        server={server}
        picked
        opened
        override={probes.promptOverrides?.["prompt-embedded-resource-uri-valid"]}
        onChange={(override) =>
          setProbes({
            ...probes,
            promptOverrides: override
              ? { "prompt-embedded-resource-uri-valid": override }
              : undefined,
          })
        }
        onInvalidChange={() => {}}
      />
      <output>{JSON.stringify(probes)}</output>
    </>
  );
}

const saved = () => JSON.parse(screen.getByRole("status").textContent ?? "{}");

it("selects a prompt, saves string arguments, and clears the check override", async () => {
  const user = userEvent.setup();
  render(<Editor />);

  const promptField = screen.getByRole("combobox", { name: "Prompt" });
  await waitFor(() => expect(promptField).toBeEnabled());
  await user.click(promptField);
  await user.click(await screen.findByRole("option", { name: "hello-prompt" }));
  expect(saved()).toEqual({
    promptOverrides: { "prompt-embedded-resource-uri-valid": { promptName: "hello-prompt" } },
  });

  // One field per argument the server lists; the optional one is folded away.
  expect(screen.getByText("Who to greet.")).toBeInTheDocument();
  expect(screen.getByText("Show optional argument (1)")).toBeInTheDocument();
  fireEvent.change(screen.getByPlaceholderText("Enter name"), {
    target: { value: "Ada" },
  });
  expect(saved().promptOverrides["prompt-embedded-resource-uri-valid"]).toEqual({
    promptName: "hello-prompt",
    arguments: { name: "Ada" },
  });

  await user.click(promptField);
  await user.click(screen.getByRole("option", { name: "No prompt selected" }));
  expect(saved().promptOverrides).toBeUndefined();
});

const withPick = (promptName: string) => ({
  promptOverrides: { "prompt-embedded-resource-uri-valid": { promptName } },
});

it("lists the arguments of a prompt picked earlier once its row is open", async () => {
  vi.mocked(listPrompts).mockClear();
  const field = (opened: boolean) => (
    <PromptCheckOverride
      server={server}
      picked
      opened={opened}
      override={{
        promptName: "hello-prompt",
        arguments: { old: "x", tone: "warm" },
      }}
      onChange={() => {}}
      onInvalidChange={() => {}}
    />
  );
  const { rerender } = render(field(false));
  // A closed row stays mounted, so it must not ask the server.
  expect(listPrompts).not.toHaveBeenCalled();

  rerender(field(true));
  expect(await screen.findByPlaceholderText("Enter name")).toHaveValue("");
  expect(screen.getByPlaceholderText("Enter tone")).toHaveValue("warm");
  // Not listed by the server, but still sent, so it is shown, last.
  expect(screen.getByPlaceholderText("Enter old")).toHaveValue("x");
  expect(
    screen
      .getAllByPlaceholderText(/^Enter /)
      .map((box) => box.getAttribute("placeholder")),
  ).toEqual(["Enter name", "Enter tone", "Enter old"]);
  expect(listPrompts).toHaveBeenCalledTimes(1);
});

it("has nothing to fill in for a prompt without arguments, and keeps the list after a pick", async () => {
  const user = userEvent.setup();
  render(<Editor initial={withPick("plain-prompt")} />);
  await user.click(screen.getByRole("combobox", { name: "Prompt" }));
  const other = await screen.findByRole("option", { name: "hello-prompt" });
  expect(screen.queryByText("Prompt arguments")).toBeNull();

  vi.mocked(listPrompts).mockClear();
  await user.click(other);
  expect(screen.getByPlaceholderText("Enter name")).toBeInTheDocument();
  expect(listPrompts).not.toHaveBeenCalled();
});

it("blocks Raw JSON that is not an object of strings", async () => {
  const valid = vi.fn();
  const onChange = vi.fn();
  render(
    <PromptCheckOverride
      server={server}
      picked
      opened
      override={{ promptName: "hello-prompt" }}
      onChange={onChange}
      onInvalidChange={valid}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Raw JSON" }));
  const box = screen.getByRole("textbox", { name: "Prompt arguments" });
  fireEvent.change(box, { target: { value: "not-json" } });
  expect(valid).toHaveBeenLastCalledWith(false);
  fireEvent.change(box, { target: { value: '{"name":1}' } });
  expect(box).toHaveAccessibleDescription(
    "Prompt argument values must be strings.",
  );
  expect(valid).toHaveBeenLastCalledWith(false);
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.change(box, { target: { value: '{"name":"Ada"}' } });
  expect(onChange).toHaveBeenLastCalledWith({
    promptName: "hello-prompt",
    arguments: { name: "Ada" },
  });
});

it("shows an argument added in Raw JSON as a field", async () => {
  render(<Editor initial={withPick("hello-prompt")} />);
  fireEvent.click(await screen.findByRole("button", { name: "Raw JSON" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Prompt arguments" }), {
    target: { value: '{"name":"Ada","extra":"y"}' },
  });
  fireEvent.click(screen.getByRole("button", { name: "Form" }));
  expect(screen.getByPlaceholderText("Enter name")).toHaveValue("Ada");
  expect(screen.getByPlaceholderText("Enter extra")).toHaveValue("y");
});

it("keeps the saved prompt selection when loading the list fails", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  vi.mocked(listPrompts)
    .mockRejectedValueOnce(new Error("Couldn't load more prompts. Try again."))
    .mockResolvedValueOnce([{ name: "hello-prompt" }]);
  render(
    <PromptCheckOverride
      server={server}
      picked
      opened={false}
      override={{ promptName: "saved-prompt" }}
      onChange={onChange}
      onInvalidChange={() => {}}
    />,
  );

  await user.click(screen.getByRole("combobox", { name: "Prompt" }));

  expect(
    await screen.findByText("Could not load prompts. Reconnect the server and try again."),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("combobox", { name: "Prompt" }).textContent,
  ).toContain("saved-prompt");
  expect(onChange).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: "Try again" }));
  await user.click(screen.getByRole("combobox", { name: "Prompt" }));
  expect(
    await screen.findByRole("option", { name: "hello-prompt" }),
  ).toBeInTheDocument();
  // Once the list has loaded, a pick the server no longer lists says so.
  expect(
    screen.getByRole("option", { name: "saved-prompt (not listed)" }),
  ).toBeInTheDocument();
  expect(listPrompts).toHaveBeenCalledTimes(2);
  expect(onChange).not.toHaveBeenCalled();
});

it("lists only prompts a run can use: no blank names, no duplicates", async () => {
  const user = userEvent.setup();
  vi.mocked(listPrompts).mockResolvedValueOnce(
    Object.assign([{ name: "  " }, { name: "hello-prompt" }, { name: "hello-prompt" }]),
  );
  render(
    <PromptCheckOverride
      server={server}
      picked
      opened={false}
      onChange={() => {}}
      onInvalidChange={() => {}}
    />,
  );

  await user.click(screen.getByRole("combobox", { name: "Prompt" }));
  await screen.findByRole("option", { name: "hello-prompt" });
  expect(
    screen.getAllByRole("option").map((option) => option.textContent),
  ).toEqual(["No prompt selected", "hello-prompt"]);
});

it("never labels a pick as saved", () => {
  render(
    <PromptCheckOverride
      server={server}
      picked
      opened={false}
      override={{ promptName: "draft-prompt" }}
      onChange={() => {}}
      onInvalidChange={() => {}}
    />,
  );

  const field = screen.getByRole("combobox", { name: "Prompt" });
  expect(field.textContent).toContain("draft-prompt");
  expect(field.textContent).not.toContain("saved");
});

it("can pick prompts named like the empty choice", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  vi.mocked(listPrompts).mockResolvedValueOnce(
    Object.assign([{ name: "none" }, { name: "__none__" }]),
  );
  render(
    <PromptCheckOverride
      server={server}
      picked
      opened={false}
      onChange={onChange}
      onInvalidChange={() => {}}
    />,
  );

  await user.click(screen.getByRole("combobox", { name: "Prompt" }));
  await user.click(await screen.findByRole("option", { name: "__none__" }));
  expect(onChange).toHaveBeenLastCalledWith({ promptName: "__none__" });

  await user.click(screen.getByRole("combobox", { name: "Prompt" }));
  await user.click(await screen.findByRole("option", { name: "none" }));
  expect(onChange).toHaveBeenLastCalledWith({ promptName: "none" });
});
