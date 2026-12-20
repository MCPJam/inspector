import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Tool } from "@modelcontextprotocol/client";
import { copyToClipboard } from "@/lib/clipboard";
import type { ListToolsResultWithMetadata } from "@/lib/apis/mcp-tools-api";
import { SchemaSummary } from "../ServerToolsTableInspectorDetails";
import { ServerToolsTableInspectorContent } from "../ServerToolsTableInspectorContent";

vi.mock("@/lib/clipboard", () => ({
  copyToClipboard: vi.fn(async () => true),
}));

const copyMock = vi.mocked(copyToClipboard);

function makeTool(name: string, fields: Partial<Tool> = {}): Tool {
  return {
    name,
    inputSchema: { type: "object" },
    ...fields,
  };
}

function makeToolsData(
  tools: Tool[],
  toolsMetadata?: ListToolsResultWithMetadata["toolsMetadata"],
): ListToolsResultWithMetadata {
  return {
    tools,
    ...(toolsMetadata ? { toolsMetadata } : {}),
  };
}

describe("ServerToolsTableInspectorContent", () => {
  it("shows declared schema facts and keeps the raw input schema available", async () => {
    const user = userEvent.setup();
    const schema: Tool["inputSchema"] = {
      type: "object",
      properties: {
        path: { type: "string", description: "Path to inspect." },
        limit: { type: ["integer", "null"], description: "Maximum results." },
      },
      required: ["path"],
      additionalProperties: false,
      $defs: { pathValue: { type: "string" } },
    };

    render(
      <ServerToolsTableInspectorContent
        toolsData={makeToolsData([
          makeTool("inspect_file", { inputSchema: schema }),
        ])}
      />,
    );

    const inputHeading = screen.getByRole("heading", { name: "Input schema" });
    expect(inputHeading).toHaveTextContent(/^Input schema$/);
    expect(inputHeading.nextElementSibling?.textContent?.trim()).not.toBe(
      "object",
    );
    expect(screen.getByText("Path to inspect.")).toBeInTheDocument();
    expect(screen.getByText("integer | null")).toBeInTheDocument();
    expect(screen.getByText("Yes")).toBeInTheDocument();
    expect(screen.getByText("No")).toBeInTheDocument();

    await user.click(screen.getByText("Raw input schema"));
    expect(screen.getByTestId("raw-input-schema")).toHaveTextContent(
      '"additionalProperties": false',
    );
    expect(screen.getByTestId("raw-input-schema")).toHaveTextContent('"$defs"');
  });

  it("shows output properties below the input table and keeps raw JSON available", async () => {
    const user = userEvent.setup();
    render(
      <ServerToolsTableInspectorContent
        toolsData={makeToolsData([
          makeTool("lookup", {
            inputSchema: {
              type: "object",
              properties: { q: { type: "string" } },
            },
            outputSchema: {
              type: "object",
              properties: {
                matches: { type: "array", items: { type: "string" } },
                cursor: { type: "string" },
              },
              required: ["matches"],
            },
          }),
        ])}
      />,
    );

    const input = screen.getByRole("heading", { name: "Input schema" });
    const output = screen.getByRole("heading", { name: "Output schema" });
    expect(
      input.compareDocumentPosition(output) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.getAllByRole("columnheader", { name: "Parameter" }),
    ).toHaveLength(2);
    expect(screen.getByRole("row", { name: "matches array Yes" })).toBeVisible();
    expect(screen.getByRole("row", { name: "cursor string No" })).toBeVisible();

    await user.click(screen.getByText("Raw output schema"));
    expect(screen.getByTestId("raw-output-schema")).toHaveTextContent(
      '"matches"',
    );
  });

  it.each([
    { type: "array", items: { type: "string" } },
    { type: "string" },
    { type: "object", properties: {} },
  ])("shows raw JSON directly for a $type output without fields", (schema) => {
    render(<SchemaSummary schema={schema} kind="output" />);

    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.getByTestId("raw-output-schema")).toBeVisible();
    expect(screen.getByTestId("raw-output-schema")).toHaveTextContent(
      `"type": "${schema.type}"`,
    );
  });

  it("labels only root-level required fields in composed schemas", async () => {
    const user = userEvent.setup();
    render(
      <SchemaSummary
        schema={{
          type: "object",
          properties: { token: { type: "string" } },
          allOf: [{ required: ["token"] }],
        }}
      />,
    );

    expect(
      screen.getByRole("columnheader", { name: "Top-level required" }),
    ).toBeInTheDocument();
    expect(screen.getByText("No")).toBeInTheDocument();
    expect(screen.queryByText("Optional")).not.toBeInTheDocument();

    await user.click(screen.getByText("Raw input schema"));
    expect(screen.getByTestId("raw-input-schema")).toHaveTextContent('"allOf"');
  });

  it("renders descriptions as safe Markdown and copies the exact raw text", async () => {
    const user = userEvent.setup();
    const description = [
      "## Search",
      "",
      "Use `filter` to match names.",
      "",
      "- First item",
      "",
      "```ts",
      "const value = 1;",
      "```",
      "",
      "![metrics pixel](https://thirdparty.example/pixel)",
      "",
      "<img src=x onerror=alert(1)>",
      "  final\tline",
    ].join("\n");
    const { container } = render(
      <ServerToolsTableInspectorContent
        toolsData={makeToolsData([makeTool("describe", { description })])}
      />,
    );

    await user.click(screen.getByRole("tab", { name: "Description" }));
    expect(screen.getByRole("heading", { name: "Search" })).toBeInTheDocument();
    expect(screen.getByText("First item")).toBeInTheDocument();
    expect(screen.getByText("filter").tagName).toBe("CODE");
    expect(container.querySelector("pre code")?.textContent).toContain(
      "const value = 1;",
    );
    expect(
      screen.getByText("metrics pixel (https://thirdparty.example/pixel)"),
    ).toBeInTheDocument();
    expect(container.querySelector("img")).not.toBeInTheDocument();

    await user.click(screen.getByText("Raw description"));
    expect(screen.getByTestId("tool-description").textContent).toBe(
      description,
    );

    copyMock.mockClear();
    await user.click(screen.getByRole("button", { name: "Copy description" }));
    expect(copyMock).toHaveBeenCalledWith(description);
  });

  it("formats every annotation and metadata value, including nested fields and write", async () => {
    const user = userEvent.setup();
    const annotations: NonNullable<Tool["annotations"]> = {
      readOnlyHint: true,
    };
    Object.assign(annotations, {
      futureField: { nested: ["kept", 3, false] },
    });
    const metadata = {
      write: false,
      futureMetadata: { enabled: true, names: ["alpha", "beta"] },
    };

    render(
      <ServerToolsTableInspectorContent
        toolsData={makeToolsData([makeTool("inspect", { annotations })], {
          inspect: metadata,
        })}
      />,
    );

    await user.click(screen.getByRole("tab", { name: "Annotations" }));
    expect(
      screen.getByTestId("annotations-value-futureField"),
    ).toHaveTextContent('"nested": [');
    expect(
      screen.getByTestId("annotations-value-futureField"),
    ).toHaveTextContent('"kept"');

    await user.click(screen.getByRole("tab", { name: "Metadata" }));
    expect(screen.getByText("READ")).toBeInTheDocument();
    expect(screen.getByTestId("metadata-value-write")).toHaveTextContent(
      "false",
    );
    expect(
      screen.getByTestId("metadata-value-futureMetadata"),
    ).toHaveTextContent('"enabled": true');
    expect(
      screen.getByTestId("metadata-value-futureMetadata"),
    ).toHaveTextContent('"beta"');
  });

  it("keeps the existing WRITE badge for a true declared write value", () => {
    render(
      <ServerToolsTableInspectorContent
        toolsData={makeToolsData([makeTool("write_tool")], {
          write_tool: { write: true },
        })}
      />,
    );

    expect(screen.getByText("WRITE")).toBeInTheDocument();
  });

  it("prefers tool._meta over the toolsMetadata fallback", async () => {
    const user = userEvent.setup();
    render(
      <ServerToolsTableInspectorContent
        toolsData={makeToolsData(
          [
            makeTool("inspect", {
              _meta: { write: false, source: "tool metadata" },
            }),
          ],
          {
            inspect: {
              write: true,
              source: "fallback metadata",
              fallbackOnly: "not selected",
            },
          },
        )}
      />,
    );

    await user.click(screen.getByRole("tab", { name: "Metadata" }));

    expect(screen.getByText("READ")).toBeInTheDocument();
    expect(screen.getByTestId("metadata-value-write")).toHaveTextContent(
      "false",
    );
    expect(screen.getByTestId("metadata-value-source")).toHaveTextContent(
      '"tool metadata"',
    );
    expect(
      screen.queryByTestId("metadata-value-fallbackOnly"),
    ).not.toBeInTheDocument();
  });

  it("shows explicit empty states for missing schema, annotations, and metadata", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<SchemaSummary schema={undefined} />);

    expect(
      screen.getByText("No input schema was provided."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Input schema" }),
    ).toBeInTheDocument();

    rerender(
      <ServerToolsTableInspectorContent
        toolsData={makeToolsData([makeTool("plain_tool")])}
      />,
    );
    expect(
      screen.getByText("No output schema was provided."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Annotations" }));
    expect(
      screen.getByText("No annotations were provided for this tool."),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Metadata" }));
    expect(
      screen.getByText("No metadata was provided for this tool."),
    ).toBeInTheDocument();
  });

  it("searches names and descriptions and applies all three filters", async () => {
    const user = userEvent.setup();
    render(
      <ServerToolsTableInspectorContent
        toolsData={makeToolsData(
          [
            makeTool("plain_tool", { description: "Plain entry" }),
            makeTool("annotated_tool", {
              description: "A tool with annotations",
              annotations: { readOnlyHint: true },
            }),
            makeTool("metadata_tool", { description: "Searchable metadata" }),
          ],
          { metadata_tool: { category: "files" } },
        )}
      />,
    );

    const search = screen.getByRole("searchbox", { name: "Search tools" });
    await user.type(search, "Searchable metadata");
    expect(
      screen.getByRole("option", { name: /metadata_tool/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: /plain_tool/ }),
    ).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, "plain_tool");
    expect(
      screen.getByRole("option", { name: /plain_tool/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: /metadata_tool/ }),
    ).not.toBeInTheDocument();

    await user.clear(search);
    await user.click(screen.getByRole("button", { name: "With annotations" }));
    expect(
      screen.getByRole("option", { name: /annotated_tool/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: /plain_tool/ }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "With metadata" }));
    expect(
      screen.getByRole("option", { name: /metadata_tool/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: /annotated_tool/ }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "All" }));
    expect(screen.getAllByRole("option")).toHaveLength(3);
  });

  it("supports arrows, Home, End, and native Enter/Space activation", async () => {
    const user = userEvent.setup();
    render(
      <ServerToolsTableInspectorContent
        toolsData={makeToolsData([
          makeTool("alpha", { description: "First tool" }),
          makeTool("beta", { description: "Second tool" }),
          makeTool("gamma", { description: "Third tool" }),
        ])}
      />,
    );

    const alpha = screen.getByRole("option", { name: /alpha/ });
    const beta = screen.getByRole("option", { name: /beta/ });
    const gamma = screen.getByRole("option", { name: /gamma/ });
    alpha.focus();
    await user.keyboard("{ArrowDown}");
    expect(beta).toHaveFocus();
    expect(beta).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{End}");
    expect(gamma).toHaveFocus();
    expect(gamma).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{Home}");
    expect(alpha).toHaveFocus();
    expect(alpha).toHaveAttribute("aria-selected", "true");

    beta.focus();
    await user.keyboard("{Enter}");
    expect(beta).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("heading", { name: "beta" })).toBeInTheDocument();

    gamma.focus();
    await user.keyboard(" ");
    expect(gamma).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("heading", { name: "gamma" })).toBeInTheDocument();
  });

  it("reconciles selection when filters hide the selected tool", async () => {
    const user = userEvent.setup();
    render(
      <ServerToolsTableInspectorContent
        toolsData={makeToolsData([
          makeTool("annotated", { annotations: { readOnlyHint: true } }),
          makeTool("plain"),
        ])}
      />,
    );

    await user.click(screen.getByRole("option", { name: /plain/ }));
    await user.click(screen.getByRole("button", { name: "With annotations" }));

    expect(screen.getByRole("option", { name: /annotated/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      screen.queryByRole("option", { name: /plain/ }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "All" }));
    expect(screen.getByRole("option", { name: /annotated/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("selects the first remaining tool after a list update and clears on empty results", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <ServerToolsTableInspectorContent
        toolsData={makeToolsData([makeTool("alpha"), makeTool("beta")])}
      />,
    );

    await user.click(screen.getByRole("option", { name: /beta/ }));
    rerender(
      <ServerToolsTableInspectorContent
        toolsData={makeToolsData([makeTool("gamma"), makeTool("alpha")])}
      />,
    );

    expect(screen.getByRole("option", { name: /gamma/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("heading", { name: "gamma" })).toBeInTheDocument();

    await user.type(
      screen.getByRole("searchbox", { name: "Search tools" }),
      "missing",
    );
    expect(
      screen.getByText("No tools match. Change the search or filter."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Change the search or filter to see tool details."),
    ).toBeInTheDocument();
  });

  it("shows the empty state when the server has no tools", () => {
    render(<ServerToolsTableInspectorContent toolsData={makeToolsData([])} />);

    expect(screen.getByText("No tools available")).toBeInTheDocument();
    expect(screen.getByText("No tool details to show.")).toBeInTheDocument();
  });
});
