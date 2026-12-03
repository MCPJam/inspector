import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { EvalsRunInCi } from "../evals-run-in-ci";
import {
  conformanceCiTarget,
  ConformanceRunInCi,
} from "../conformance-run-in-ci";
import type { ServerWithName } from "@/hooks/use-app-state";

function server(config: Record<string, unknown>): ServerWithName {
  return { name: "demo", config } as unknown as ServerWithName;
}

describe("EvalsRunInCi", () => {
  it("shows the API key step and the expanded workflow, without Done", () => {
    render(<EvalsRunInCi projectId="proj_1" suiteId="suite_1" />);
    fireEvent.click(screen.getByRole("button", { name: "Run in CI/CD" }));
    expect(screen.getByText("Add your MCPJam API key to GitHub")).toBeTruthy();
    expect(
      screen.getByText("Add the workflow to your repository"),
    ).toBeTruthy();
    expect(screen.getByText(/secrets\.MCPJAM_API_KEY/)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Copy MCPJAM_API_KEY" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy workflow" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Download/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
  });
});

describe("ConformanceRunInCi", () => {
  it("has one unnumbered step and no secret for a public server", () => {
    const target = conformanceCiTarget(
      server({ url: "https://mcp.example.com/mcp" }),
      ["protocol", "oauth"],
    );
    expect(target).toMatchObject({ suites: ["protocol"], tokenHeader: null });
    render(<ConformanceRunInCi target={target!} />);
    fireEvent.click(screen.getByRole("button", { name: "Run in CI/CD" }));
    expect(
      screen.getByText("Add the workflow to your repository"),
    ).toBeTruthy();
    expect(screen.queryByText("1")).toBeNull();
    expect(screen.queryByText(/MCP_SERVER_TOKEN/)).toBeNull();
  });

  it("asks for MCP_SERVER_TOKEN when the server sends a credential", () => {
    const target = conformanceCiTarget(
      server({
        url: "https://mcp.example.com/mcp",
        requestInit: { headers: { Authorization: "Bearer x" } },
      }),
      ["protocol"],
    );
    render(<ConformanceRunInCi target={target!} />);
    fireEvent.click(screen.getByRole("button", { name: "Run in CI/CD" }));
    expect(screen.getByText("Add your server token to GitHub")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Copy MCP_SERVER_TOKEN" }),
    ).toBeTruthy();
  });

  it.each([
    "http://localhost:3000/mcp",
    "http://127.0.0.1:3000/mcp",
    "https://user:pass@mcp.example.com/mcp",
    "https://mcp.example.com/mcp?token=abc",
    "https://mcp.example.com/${{ secrets.X }}",
  ])("is unavailable for a URL CI cannot use safely: %s", (url) => {
    expect(conformanceCiTarget(server({ url }), ["protocol"])).toBe(null);
  });

  it("is unavailable for a stdio server", () => {
    expect(conformanceCiTarget(server({ command: "node" }), ["protocol"])).toBe(
      null,
    );
  });
});
