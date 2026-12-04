import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { ServerWithName } from "@/hooks/use-app-state";
import { listPromptsForConformancePicker } from "@/lib/apis/mcp-prompts-api";
import type { ConformanceProbes } from "@/shared/conformance-settings";
import { PromptCheckOverride } from "../PromptCheckOverride";

vi.mock("@/lib/apis/mcp-prompts-api", () => ({
  listPromptsForConformancePicker: vi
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
        override={probes.promptOverrides?.["prompt-image-data-base64"]}
        onChange={(override) =>
          setProbes({
            ...probes,
            promptOverrides: override
              ? { "prompt-image-data-base64": override }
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
    promptOverrides: { "prompt-image-data-base64": { promptName: "hello-prompt" } },
  });

  fireEvent.change(screen.getByRole("textbox", { name: "Arguments (JSON)" }), {
    target: { value: '{"name":"Ada"}' },
  });
  expect(saved().promptOverrides["prompt-image-data-base64"]).toEqual({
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
  vi.mocked(listPromptsForConformancePicker)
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
  expect(
    screen.getByRole("option", { name: "saved-prompt (saved)" }),
  ).toBeInTheDocument();
  expect(listPromptsForConformancePicker).toHaveBeenCalledTimes(2);
  expect(onChange).not.toHaveBeenCalled();
});
