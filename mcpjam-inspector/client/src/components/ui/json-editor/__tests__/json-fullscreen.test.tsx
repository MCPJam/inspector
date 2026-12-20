import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import { JsonEditor, ScrollableJsonView } from "../index";
import { ExpandableJsonBlock } from "../json-fullscreen-button";
import { SchemaViewer } from "../../schema-viewer";

const value = { nested: { result: { message: "hello" } } };

it.each([
  [
    "truncated diff",
    <ExpandableJsonBlock value={value}>
      <pre>…</pre>
    </ExpandableJsonBlock>,
  ],
  ["tree", <JsonEditor viewOnly collapsible value={value} />],
  ["flat", <JsonEditor viewOnly value={value} />],
  ["toolbar", <JsonEditor readOnly value={value} />],
  ["hidden toolbar", <JsonEditor readOnly showToolbar={false} value={value} />],
  ["scrollable", <ScrollableJsonView value={value} />],
  ["schema", <SchemaViewer schema={value} />],
  ["raw", <JsonEditor viewOnly rawContent={JSON.stringify(value)} />],
] as const)("opens a single searchable dialog from %s", async (_, viewer) => {
  const user = userEvent.setup();
  render(viewer);
  const button = screen.getByRole("button", { name: "Expand JSON" });
  await user.click(button);
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.queryByLabelText("Expand JSON")).toBeNull();
  await user.type(dialog.getByLabelText("Search full payload"), "hello");
  expect(dialog.getByText("1 of 1")).toBeVisible();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(button).toHaveFocus();
});

it("keeps the parent dialog open and the original snapshot while streaming", async () => {
  const user = userEvent.setup();
  const view = (n: number) => (
    <Dialog open>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Details</DialogTitle>
        <JsonEditor viewOnly value={{ n }} />
      </DialogContent>
    </Dialog>
  );
  const { rerender } = render(view(123));
  await user.click(screen.getByLabelText("Expand JSON"));
  const preview = await screen.findByRole("dialog", { name: "JSON" });
  rerender(view(456));
  expect(preview).toHaveTextContent("123");
  await user.keyboard("{Escape}");
  expect(screen.getByRole("dialog", { name: "Details" })).toHaveTextContent(
    "456",
  );
});
