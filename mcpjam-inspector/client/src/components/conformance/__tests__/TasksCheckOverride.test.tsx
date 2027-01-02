import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { ConformanceProbes } from "@/hooks/use-conformance-probes";
import { TasksCheckOverride, TasksSuiteDefaults } from "../TasksCheckOverride";

// The answers box is a code editor, which jsdom cannot type in.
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

const ANSWERS = "Answers to the task's questions (optional)";
function SuiteAnswers({
  saved,
  valid = vi.fn(),
}: {
  saved?: Record<string, unknown>;
  valid?: (part: string, valid: boolean) => void;
}) {
  const [probes, setProbes] = useState<ConformanceProbes>({
    tasksProbe: {
      toolName: "default",
      ...(saved ? { inputResponses: saved } : {}),
    },
  });
  return (
    <TasksSuiteDefaults
      tools={tools}
      probes={probes}
      onChange={setProbes}
      onValidChange={valid}
    />
  );
}
const fold = () => screen.getByText(ANSWERS).closest("details")!;
const answersBox = () => fold().querySelector("textarea")!;

it("starts with the answers closed, and opens to an empty box with no example", async () => {
  render(<SuiteAnswers />);
  expect(fold().open).toBe(false);
  expect(fold().querySelector("summary")).toHaveTextContent(ANSWERS);
  expect(screen.queryByText(/ set$/)).toBeNull();

  await userEvent.click(screen.getByText(ANSWERS));
  expect(fold().open).toBe(true);
  expect(answersBox()).toHaveValue("");
  expect(answersBox()).not.toHaveAttribute("placeholder");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("says how many answers are saved while closed", async () => {
  render(<SuiteAnswers saved={{ name: {}, city: {} }} />);
  expect(fold().open).toBe(false);
  expect(screen.getByText("· 2 set")).toBeInTheDocument();
  await userEvent.click(screen.getByText(ANSWERS));
  await waitFor(() => expect(screen.queryByText("· 2 set")).toBeNull());
});

it("keeps the error in view with the answers closed, until they are fixed", async () => {
  const valid = vi.fn();
  const answersValid = () =>
    valid.mock.calls.filter(([part]) => part === "tasksProbeAnswers").at(-1)?.[1];
  render(<SuiteAnswers saved={{ name: {} }} valid={valid} />);
  await userEvent.click(screen.getByText(ANSWERS));
  fireEvent.change(answersBox(), { target: { value: '{ "name": ' } });
  await userEvent.click(screen.getByText(ANSWERS));

  expect(fold().open).toBe(false);
  const error = screen.getByRole("alert");
  expect(error).toHaveTextContent(/Enter a JSON object/);
  expect(fold()).not.toContainElement(error);
  expect(answersBox()).toHaveAttribute("aria-describedby", error.id);
  // The last good answers are not what the box holds, so they are not counted.
  expect(screen.queryByText("· 1 set")).toBeNull();
  expect(answersValid()).toBe(false);

  fireEvent.change(answersBox(), { target: { value: "" } });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(answersBox()).not.toHaveAttribute("aria-describedby");
  expect(answersValid()).toBe(true);
});

it("clears answer validity when the custom check is deselected", async () => {
  const valid = vi.fn();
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
  expect(screen.getAllByText(ANSWERS)).toHaveLength(2);
  view.rerender(
    <Editor checkId="tasks-update-ack-shape" picked={false} valid={valid} />,
  );
  await waitFor(() =>
    expect(valid).toHaveBeenCalledWith("tasks-update-ack-shape:answers", true),
  );
  expect(screen.getAllByText(ANSWERS)).toHaveLength(1);
});
