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
    .mockResolvedValue([{ name: "hello-prompt" }]),
}));

const server = {
  name: "server",
  connectionStatus: "connected",
} as ServerWithName;

function Editor() {
  const [probes, setProbes] = useState<ConformanceProbes>({});
  return (
    <>
      <PromptCheckOverride
        server={server}
        picked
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

  fireEvent.change(screen.getByRole("textbox", { name: "Arguments (JSON)" }), {
    target: { value: '{"name":"Ada"}' },
  });
  expect(saved().promptOverrides["prompt-embedded-resource-uri-valid"]).toEqual({
    promptName: "hello-prompt",
    arguments: { name: "Ada" },
  });

  await user.click(promptField);
  await user.click(screen.getByRole("option", { name: "No prompt selected" }));
  expect(saved().promptOverrides).toBeUndefined();
});

it("blocks invalid prompt argument JSON", async () => {
  const valid = vi.fn();
  render(
    <PromptCheckOverride
      server={server}
      picked
      override={{ promptName: "hello-prompt" }}
      onChange={() => {}}
      onInvalidChange={valid}
    />,
  );
  const argumentsField = await screen.findByRole("textbox", { name: "Arguments (JSON)" });
  await userEvent.clear(argumentsField);
  await userEvent.type(argumentsField, "not-json");
  expect(screen.getByText("Enter a JSON object with string values.")).toBeInTheDocument();
  expect(valid).toHaveBeenLastCalledWith(false);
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
