import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ListToolsResultWithMetadata } from "@/lib/apis/mcp-tools-api";
import { ServerToolsTabBody } from "../ServerDetailTabBodies";

function makeToolsData(): ListToolsResultWithMetadata {
  return {
    tools: [
      {
        name: "search",
        description: "Search the index",
        inputSchema: { type: "object" },
      },
    ],
  };
}

type ToolsController = Parameters<typeof ServerToolsTabBody>[0]["controller"];

function makeController({
  isConnected = true,
  isLoading = false,
  data = makeToolsData(),
  error = null,
}: {
  isConnected?: boolean;
  isLoading?: boolean;
  data?: ListToolsResultWithMetadata | null;
  error?: string | null;
} = {}): ToolsController {
  return {
    connection: { isConnected },
    tools: { isLoading, data, error },
  };
}

describe("ServerToolsTabBody", () => {
  it("keeps the existing list presentation as the default", () => {
    render(<ServerToolsTabBody controller={makeController()} />);

    expect(screen.getByText("Search the index")).toBeInTheDocument();
    expect(
      screen.queryByRole("searchbox", { name: "Search tools" }),
    ).not.toBeInTheDocument();
  });

  it("renders the table inspector only when its presentation is selected", () => {
    render(
      <ServerToolsTabBody
        controller={makeController()}
        presentation="table-inspector"
      />,
    );

    expect(
      screen.getByRole("searchbox", { name: "Search tools" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Summary" })).toBeInTheDocument();
    expect(screen.getAllByRole("tab")).toHaveLength(4);
  });

  it("retains disconnected, loading, and error gates", () => {
    const { rerender } = render(
      <ServerToolsTabBody
        controller={makeController({ isConnected: false })}
        presentation="table-inspector"
      />,
    );
    expect(
      screen.getByText("Connect to view tools metadata"),
    ).toBeInTheDocument();

    rerender(
      <ServerToolsTabBody
        controller={makeController({ isLoading: true, data: null })}
        presentation="table-inspector"
      />,
    );
    expect(screen.getByText("Loading tools metadata...")).toBeInTheDocument();

    rerender(
      <ServerToolsTabBody
        controller={makeController({
          data: null,
          error: "Network unavailable",
        })}
        presentation="table-inspector"
      />,
    );
    expect(
      screen.getByText(
        "Tools metadata could not be loaded. Reconnect the server to try again.",
      ),
    ).toBeInTheDocument();
  });
});
