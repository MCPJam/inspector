import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { EvalsRunInCi } from "../evals-run-in-ci";
import {
  conformanceCiTarget,
  ConformanceRunInCi,
} from "../conformance-run-in-ci";
import type { ServerWithName } from "@/hooks/use-app-state";

vi.mock("@/components/evals/sdk-eval-quickstart", () => ({
  CreateApiKeyStep: ({
    onKeyCreated,
  }: {
    onKeyCreated: (value: string) => void;
  }) => (
    <button type="button" onClick={() => onKeyCreated("sk_test_123")}>
      Create API key
    </button>
  ),
}));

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
    expect(
      screen.getByText(/Add it as a repository secret in GitHub Actions/),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Learn more" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Copy prompt for your agent/ }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
  });

  it("shows a key created in the drawer with Copy inside its container", () => {
    render(<EvalsRunInCi projectId="proj_1" suiteId="suite_1" />);
    fireEvent.click(screen.getByRole("button", { name: "Run in CI/CD" }));
    expect(screen.queryByText("sk_test_123")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Create API key" }));
    expect(screen.getByText("sk_test_123")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy API key" })).toBeTruthy();
  });

  it("drops the created key when the drawer closes", () => {
    render(<EvalsRunInCi projectId="proj_1" suiteId="suite_1" />);
    fireEvent.click(screen.getByRole("button", { name: "Run in CI/CD" }));
    fireEvent.click(screen.getByRole("button", { name: "Create API key" }));
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    fireEvent.click(screen.getByRole("button", { name: "Run in CI/CD" }));
    expect(screen.queryByText("sk_test_123")).toBeNull();
    expect(screen.getByRole("button", { name: "Create API key" })).toBeTruthy();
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

  it("keeps a protected server to the workflow step, which reads MCP_SERVER_TOKEN", () => {
    const target = conformanceCiTarget(
      server({
        url: "https://mcp.example.com/mcp",
        requestInit: { headers: { Authorization: "Bearer x" } },
      }),
      ["protocol"],
    );
    render(<ConformanceRunInCi target={target!} />);
    fireEvent.click(screen.getByRole("button", { name: "Run in CI/CD" }));
    expect(
      screen.getByText("Add the workflow to your repository"),
    ).toBeTruthy();
    expect(screen.queryByText("1")).toBeNull();
    expect(screen.getByText(/secrets\.MCP_SERVER_TOKEN/)).toBeTruthy();
  });

  it("is unavailable for a non-Bearer Authorization scheme", () => {
    expect(
      conformanceCiTarget(
        server({
          url: "https://mcp.example.com/mcp",
          requestInit: { headers: { Authorization: "Basic dXNlcjpwYXNz" } },
        }),
        ["protocol"],
      ),
    ).toBe(null);
  });

  it("treats a redacted bearer token as protected", () => {
    const target = conformanceCiTarget(
      server({ url: "https://mcp.example.com/mcp", hasBearerToken: true }),
      ["protocol"],
    );
    expect(target?.tokenHeader).toBe("Authorization");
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
