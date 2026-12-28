import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { ConformanceProbes } from "@/hooks/use-conformance-probes";
import { TasksCheckOverride, TasksSuiteDefaults } from "../TasksCheckOverride";

/** A tool option: its name, then its safety badge. */
const toolOption = (name: string, tag: string) =>
  new RegExp(`^${name}\\s*·\\s*${tag}$`);

const tools = {
  status: "ready" as const,
  tools: ["default", "other"].map((name) => ({
    name,
    readOnly: true,
    destructive: false,
    hasOutputSchema: false,
  })),
};
function Editor({
  checkId = "tasks-inline-result",
  picked = true,
  valid = vi.fn(),
}: {
  checkId?: string;
  picked?: boolean;
  valid?: (part: string, valid: boolean) => void;
}) {
  const [probes, setProbes] = useState<ConformanceProbes>({
    tasksProbe: { toolName: "default", arguments: { original: true } },
  });
  return (
    <>
      <TasksSuiteDefaults
        tools={tools}
        probes={probes}
        onChange={setProbes}
        onValidChange={() => {}}
      />
      <TasksCheckOverride
        checkId={checkId}
        checkTitle="Inline Result"
        picked={picked}
        tools={tools}
        probes={probes}
        onChange={setProbes}
        onValidChange={valid}
      />
      <output>{JSON.stringify(probes)}</output>
    </>
  );
}
const saved = () =>
  JSON.parse(screen.getByRole("status").textContent ?? "{}");
const toolField = () =>
  screen.getByRole("combobox", {
    name: "Tool that creates a task for Inline Result",
  });

it("shows the suite tool in its dropdown, with no box, and keeps a new pick as its own", async () => {
  const user = userEvent.setup();
  render(<Editor />);
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(toolField()).toHaveTextContent("default");

  await user.click(toolField());
  await user.click(screen.getByRole("option", { name: toolOption("other", "read-only") }));
  expect(saved()).toEqual({
    tasksProbe: { toolName: "default", arguments: { original: true } },
    tasksOverrides: { "tasks-inline-result": { toolName: "other" } },
  });
  expect(toolField()).toHaveTextContent("other");
});

it("fills every row with a new suite tool, replacing their own picks", async () => {
  const user = userEvent.setup();
  render(<Editor />);
  await user.click(toolField());
  await user.click(screen.getByRole("option", { name: toolOption("other", "read-only") }));
  expect(saved().tasksOverrides).toEqual({
    "tasks-inline-result": { toolName: "other" },
  });

  await user.click(
    screen.getByRole("combobox", { name: "Tool that creates a task" }),
  );
  await user.click(screen.getByRole("option", { name: toolOption("other", "read-only") }));
  expect(saved()).toEqual({
    tasksProbe: { toolName: "other" },
    tasksOverrides: {},
  });
  expect(toolField()).toHaveTextContent("other");
});

it("offers no Not set on a row while the suite tool is set", async () => {
  const user = userEvent.setup();
  render(<Editor />);
  await user.click(toolField());
  expect(screen.queryByRole("option", { name: "Not set" })).toBeNull();
  expect(
    screen.getByRole("option", { name: toolOption("default", "read-only") }),
  ).toBeInTheDocument();
});

it.each(["tasks-invalid-task-id-rejected"])("has no picker for %s", (checkId) => {
  render(<Editor checkId={checkId} />);
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(
    screen.queryByRole("combobox", { name: /^Tool that creates a task for / }),
  ).toBeNull();
});

it("clears answer validity when the custom check is deselected", async () => {
  const valid = vi.fn();
  const answers = "Answers to the task's questions (optional)";
  const view = render(
    <Editor checkId="tasks-update-ack-shape" valid={valid} />,
  );
  await userEvent.click(
    screen.getByRole("combobox", {
      name: "Tool that creates a task for Inline Result",
    }),
  );
  await userEvent.click(
    screen.getByRole("option", { name: toolOption("other", "read-only") }),
  );
  // The suite's answers field shows too, so this check's is the second.
  expect(screen.getAllByRole("textbox", { name: answers })).toHaveLength(2);
  view.rerender(
    <Editor checkId="tasks-update-ack-shape" picked={false} valid={valid} />,
  );
  await waitFor(() =>
    expect(valid).toHaveBeenCalledWith("tasks-update-ack-shape:answers", true),
  );
  expect(screen.getAllByRole("textbox", { name: answers })).toHaveLength(1);
});
