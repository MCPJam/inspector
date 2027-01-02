import { fireEvent, render, screen, within } from "@testing-library/react";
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

it.each([true, false])(
  "shows numbered rows immediately on opening and after folding (viewOnly %s)",
  (viewOnly) => {
    render(<JsonEditor viewOnly={viewOnly} value={value} />);
    fireEvent.click(screen.getByRole("button", { name: /^Expand JSON/ }));
    const dialog = within(screen.getByRole("dialog"));
    const tree = dialog.getByRole("region").querySelector(".json-numbered-tree");
    expect(tree?.children).toHaveLength(7);
    fireEvent.click(dialog.getByText("Collapse all"));
    expect(tree?.children).toHaveLength(1);
    fireEvent.click(dialog.getByText("Expand all"));
    expect(tree?.children).toHaveLength(7);
  },
);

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
  expect(await screen.findByRole("dialog")).toHaveClass("ph-no-capture");
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByRole("region")).toHaveTextContent("hello");
  expect(dialog.queryByLabelText("Expand JSON")).toBeNull();
  await user.type(dialog.getByLabelText("Search full payload"), "hello");
  expect(dialog.getByText("1 of 1")).toBeVisible();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(button).toHaveFocus();
});

it("returns to the original preview when JSON formatting fails", async () => {
  const user = userEvent.setup();
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  render(
    <ExpandableJsonBlock value={circular}>
      <pre>Original preview</pre>
    </ExpandableJsonBlock>,
  );
  const trigger = screen.getByLabelText("Expand JSON");
  await user.click(trigger);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Couldn’t display this data as JSON. Press Esc to return to the original view.",
  );
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(trigger).toHaveFocus();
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

it("folds only embedded content and keeps search, copy and toggles lossless", async () => {
  const user = userEvent.setup();
  const html = "<section>searchable</section>";
  const data = {
    nested: [{ html, svg: "<svg/>", blob: "QUJD", uri: "data:,hello" }],
    url: "https://example.com",
    text: "plain words ".repeat(120).trim(),
  };
  render(<JsonEditor viewOnly collapsible value={data} />);
  expect(screen.getByText(JSON.stringify(html))).toBeVisible();
  await user.click(screen.getByLabelText("Expand JSON"));
  const dialog = within(await screen.findByRole("dialog"));
  const region = dialog.getByRole("region");
  expect(region).toHaveTextContent(data.text);
  expect(region).toHaveTextContent(data.url);
  expect(region).not.toHaveTextContent("searchable");
  for (const kind of ["Data URI", "Base64", "HTML", "SVG"]) {
    expect(
      dialog.getByRole("button", {
        name: new RegExp(`Expand ${kind} at`),
        expanded: false,
      }),
    ).toBeVisible();
  }
  await user.click(dialog.getByLabelText("Copy root.nested.0.html"));
  expect(await navigator.clipboard.readText()).toBe(html);
  const search = dialog.getByLabelText("Search full payload");
  await user.type(search, "searchable");
  expect(dialog.getByText("1 of 1")).toBeVisible();
  await user.clear(search);
  expect(region).not.toHaveTextContent("searchable");
  await user.click(dialog.getByLabelText("Expand HTML at root.nested.0.html"));
  expect(region).toHaveTextContent(html);
  expect(region.querySelector("section")).toBeNull();
  await user.click(
    dialog.getByLabelText("Collapse HTML at root.nested.0.html"),
  );
  expect(region).not.toHaveTextContent("searchable");
  expect(dialog.queryByText("Expand all")).toBeNull();
  await user.click(dialog.getByText("Collapse all"));
  expect(dialog.queryByText("Collapse all")).toBeNull();
  await user.click(dialog.getByText("Expand all"));
  for (const text of Object.values(data.nested[0]))
    expect(region).toHaveTextContent(text);
  await user.click(dialog.getByText("Collapse all"));
  await user.click(dialog.getByLabelText("Toggle root"));
  expect(dialog.getByText("Collapse all")).toBeVisible();
  expect(region).not.toHaveTextContent("searchable");
  await user.click(dialog.getByLabelText("Toggle root"));
  expect(dialog.getByText("Expand all")).toBeVisible();
});

it.each([true, false])(
  "keeps incomplete edits and undo history when resizing (toolbar %s)",
  async (showToolbar) => {
    const user = userEvent.setup();
    render(
      <Dialog open>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Client Context</DialogTitle>
          <JsonEditor
            rawContent="{}"
            mode="edit"
            showToolbar={showToolbar}
            showModeToggle={false}
            editSurface="legacy"
          />
        </DialogContent>
      </Dialog>,
    );
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: '{"x":' },
    });
    await user.click(screen.getByLabelText("Expand JSON editor"));
    const dialog = within(screen.getByRole("dialog", { name: "Edit JSON" }));
    const field = dialog.getByRole("textbox");
    expect(field).toHaveValue('{"x":');
    fireEvent.change(field, { target: { value: '{"x":1' } });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Edit JSON" })).toBeNull();
    const inline = screen.getByRole("textbox");
    expect(inline).toHaveValue('{"x":1');
    fireEvent.keyDown(inline, { key: "z", ctrlKey: true });
    expect(inline).toHaveValue('{"x":');
  },
);

it("opens the default CodeMirror editor and returns to Edit mode", async () => {
  const user = userEvent.setup();
  render(<JsonEditor rawContent='{"a":1}' mode="edit" />);
  await user.click(screen.getByLabelText("Expand JSON editor"));
  expect(screen.getByRole("dialog")).toHaveTextContent('"a"');
  await user.click(screen.getByLabelText("Exit fullscreen"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("textbox")).toHaveTextContent('"a"');
});

it("switches between the live draft and a searchable tree in a controlled edit-only pane", async () => {
  const user = userEvent.setup();
  render(
    <JsonEditor
      rawContent="{}"
      mode="edit"
      showModeToggle={false}
      editSurface="legacy"
    />,
  );
  await user.click(screen.getByLabelText("Expand JSON editor"));
  const dialog = within(screen.getByRole("dialog"));
  const draft = '{"name":"latest"}';
  fireEvent.change(dialog.getByRole("textbox"), { target: { value: draft } });
  await user.click(dialog.getByRole("button", { name: "View" }));
  expect(await dialog.findByLabelText("Full payload")).toHaveTextContent(
    "latest",
  );
  expect(dialog.getByLabelText("Search full payload")).toBeVisible();
  await user.click(dialog.getByRole("button", { name: "Edit" }));
  expect(dialog.getByRole("textbox")).toHaveValue(draft);
  fireEvent.change(dialog.getByRole("textbox"), {
    target: { value: '{"name":' },
  });
  await user.click(dialog.getByRole("button", { name: "View" }));
  expect(await dialog.findByText(/Showing raw text/)).toBeVisible();
  await user.click(dialog.getByRole("button", { name: "Edit" }));
  expect(dialog.getByRole("textbox")).toHaveValue('{"name":');
  await user.keyboard("{Escape}");
  expect(screen.getByRole("textbox")).toHaveValue('{"name":');
  expect(screen.queryByRole("button", { name: "View" })).toBeNull();
});

it("allows editing when opened from View and keeps read-only panes locked", async () => {
  const user = userEvent.setup();
  const { rerender } = render(
    <JsonEditor value={value} editSurface="legacy" />,
  );
  await user.click(screen.getByLabelText("Expand JSON editor"));
  const dialog = within(screen.getByRole("dialog"));
  expect(await dialog.findByLabelText("Full payload")).toHaveTextContent(
    "hello",
  );
  await user.click(dialog.getByRole("button", { name: "Edit" }));
  fireEvent.change(dialog.getByRole("textbox"), {
    target: { value: '{"name":"updated"}' },
  });
  await user.keyboard("{Escape}");
  expect(screen.getByText('"updated"')).toBeVisible();
  rerender(<JsonEditor value={value} readOnly />);
  await user.click(screen.getByLabelText("Expand JSON"));
  expect(
    within(await screen.findByRole("dialog")).queryByRole("button", {
      name: "Edit",
    }),
  ).toBeNull();
});

it.each(["value", "raw"])(
  "keeps an invalid %s draft visible after Escape and a parent render",
  async (kind) => {
    const user = userEvent.setup();
    const pane = () => (
      <JsonEditor
        {...(kind === "raw" ? { rawContent: "{}" } : { value: {} })}
        editSurface="legacy"
        onValidationError={() => {}}
      />
    );
    const { rerender } = render(pane());
    await user.click(screen.getByLabelText("Expand JSON editor"));
    const dialog = within(screen.getByRole("dialog"));
    await user.click(dialog.getByRole("button", { name: "Edit" }));
    const draft = '{"unfinished":';
    fireEvent.change(dialog.getByRole("textbox"), { target: { value: draft } });
    await user.click(dialog.getByRole("button", { name: "View" }));
    await user.keyboard("{Escape}");
    rerender(pane());
    expect(await screen.findByText(/Showing raw text/)).toBeVisible();
    expect(document.body).toHaveTextContent(draft);
    await user.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("textbox")).toHaveValue(draft);
  },
);

it("copies the exact fullscreen draft including large integers", async () => {
  const user = userEvent.setup();
  const draft = '{"id":9007199254740993}';
  render(<JsonEditor rawContent={draft} />);
  await user.click(screen.getByLabelText("Expand JSON editor"));
  await user.click(await screen.findByRole("button", { name: "Copy full payload" }));
  expect(await navigator.clipboard.readText()).toBe(draft);
});

it("only shows search arrows for multiple matches", async () => {
  const user = userEvent.setup();
  render(<JsonEditor viewOnly value={["apple", "apricot"]} />);
  await user.click(screen.getByLabelText("Expand JSON"));
  const dialog = within(await screen.findByRole("dialog"));
  const search = dialog.getByLabelText("Search full payload");
  const arrows = () => dialog.queryAllByRole("button", { name: /^(Next|Previous) match$/ });
  expect(arrows()).toHaveLength(0);
  await user.type(search, "ap");
  expect(arrows()).toHaveLength(2);
  await user.type(search, "p");
  expect(dialog.getByText("1 of 1")).toBeVisible();
  expect(arrows()).toHaveLength(0);
  await user.type(search, "x");
  expect(dialog.getByText("0 matches")).toBeVisible();
  expect(arrows()).toHaveLength(0);
  await user.clear(search);
  expect(dialog.queryByText("0 matches")).toBeNull();
  expect(arrows()).toHaveLength(0);
});
