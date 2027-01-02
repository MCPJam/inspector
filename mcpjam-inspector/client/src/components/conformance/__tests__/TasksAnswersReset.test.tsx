import { useState } from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { TasksCheckOverride } from "../TasksCheckOverride";
import {
  tasksRunOptions,
  type ConformanceProbes,
} from "@/hooks/use-conformance-probes";

// The answers box is a code editor, which jsdom cannot type in.
vi.mock("@/components/events/SubscribeForm", () => ({
  EventJsonEditor: ({
    label,
    value,
    onChange,
  }: {
    label: string;
    value: string;
    onChange: (value: string) => void;
  }) => (
    <textarea
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));

/** A tool option: its name, then its safety badge. */
const toolOption = (name: string, tag: string) =>
  new RegExp(`^${name}\\s*·\\s*${tag}$`);

function Editor() {
  const [probes, setProbes] = useState<ConformanceProbes>({
    tasksProbe: { toolName: "finish" },
  });
  return (
    <>
      <TasksCheckOverride
        checkId="tasks-update-ack-shape"
        picked
        tools={{
          status: "ready",
          tools: ["finish", "ask"].map((name) => ({
            name,
            readOnly: true,
            destructive: false,
            hasOutputSchema: false,
          })),
        }}
        probes={probes}
        onChange={setProbes}
        onValidChange={() => {}}
      />
      <output>
        {JSON.stringify(
          tasksRunOptions(probes, { tasks: ["tasks-update-ack-shape"] }),
        )}
      </output>
    </>
  );
}
it("sends newly entered answers after clearing and reconfiguring the update override", async () => {
  const user = userEvent.setup();
  render(<Editor />);
  await user.click(screen.getByRole("combobox"));
  await user.click(screen.getByRole("option", { name: toolOption("ask", "read-only") }));
  fireEvent.change(
    screen.getByRole("textbox", {
      name: "Answers to the task's questions (optional)",
    }),
    { target: { value: '{"name":"old"}' } },
  );
  // A row has no "Not set" while the suite tool is set: another tool clears it.
  await user.click(screen.getByRole("combobox"));
  await user.click(screen.getByRole("option", { name: toolOption("finish", "read-only") }));
  await user.click(screen.getByRole("combobox"));
  await user.click(screen.getByRole("option", { name: toolOption("ask", "read-only") }));
  const answers = screen.getByRole("textbox", {
    name: "Answers to the task's questions (optional)",
  });
  expect(answers).toHaveValue("");
  fireEvent.change(answers, { target: { value: '{"name":"new"}' } });
  expect(
    JSON.parse(screen.getByRole("status").textContent ?? "{}"),
  ).toMatchObject({
    checkOverrides: { "tasks-update-ack-shape": { toolName: "ask", inputResponses: { name: "new" } } },
  });
});
