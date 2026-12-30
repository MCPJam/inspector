import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { EvalsRunInCi } from "../evals-run-in-ci";
import {
  conformanceCiTarget,
  ConformanceRunInCi,
} from "../conformance-run-in-ci";
import type { ServerWithName } from "@/hooks/use-app-state";
import {
  buildConformanceWorkflow,
  CI_CLI_VERSION,
} from "@/lib/ci-cd/ci-workflows";

const configState = vi.hoisted(() => ({ hostedMode: false }));

vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return {
    ...actual,
    get HOSTED_MODE() {
      return configState.hostedMode;
    },
  };
});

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
    "http://10.0.0.5/mcp",
    "http://172.20.1.1/mcp",
    "http://192.168.1.10/mcp",
    "http://169.254.169.254/mcp",
    "http://[fd12:3456::1]/mcp",
    "http://[fe80::1]/mcp",
    "https://user:pass@mcp.example.com/mcp",
    "https://mcp.example.com/mcp?token=abc",
    "https://mcp.example.com/${{ secrets.X }}",
  ])("is unavailable for a URL CI cannot use safely: %s", (url) => {
    expect(conformanceCiTarget(server({ url }), ["protocol"])).toBe(null);
  });

  it.each([
    ["an OAuth login", { oauthTokens: { access_token: "a" } }],
    ["OAuth as its auth method", { authMethod: "oauth" }],
    ["XAA", { useXaa: true }],
    ["only the legacy OAuth flag", { useOAuth: true }],
  ])("is unavailable for a server with %s", (_, fields) => {
    expect(
      conformanceCiTarget(
        {
          ...server({ url: "https://mcp.example.com/mcp" }),
          ...fields,
        } as ServerWithName,
        ["protocol"],
      ),
    ).toBe(null);
  });

  it("is unavailable for an Auto server, which may have signed in with OAuth", () => {
    expect(
      conformanceCiTarget(
        {
          ...server({ url: "https://mcp.example.com/mcp" }),
          authMethod: "auto",
          useOAuth: true,
        } as ServerWithName,
        ["protocol"],
      ),
    ).toBe(null);
  });

  it.each([
    { hasLogin: false, eligible: true },
    { hasLogin: true, eligible: false },
  ])("allows Auto in CI only without a saved hosted login: $hasLogin", ({ hasLogin, eligible }) => {
    const target = conformanceCiTarget(
      {
        ...server({ url: "https://mcp.example.com/mcp" }),
        authMethod: "auto",
        useOAuth: true,
      },
      ["protocol"],
      undefined,
      hasLogin,
    );
    expect(target?.tokenHeader).toBe(eligible ? null : undefined);
  });

  it("is unavailable for a saved refresh token", () => {
    expect(
      conformanceCiTarget(
        server({
          url: "https://mcp.example.com/mcp",
          refreshToken: "r",
          clientId: "c",
        }),
        ["protocol"],
      ),
    ).toBe(null);
  });

  it.each([{ "X-Auth-Token": "x" }, { "X-API-Key": "x", Cookie: "c" }])(
    "is unavailable for headers it can't carry: %o",
    (headers) => {
      expect(
        conformanceCiTarget(
          server({
            url: "https://mcp.example.com/mcp",
            requestInit: { headers },
          }),
          ["protocol"],
        ),
      ).toBe(null);
    },
  );

  it("is unavailable for saved headers the browser can't see", () => {
    expect(
      conformanceCiTarget(
        {
          ...server({ url: "https://mcp.example.com/mcp" }),
          hasHeaders: true,
        } as ServerWithName,
        ["protocol"],
      ),
    ).toBe(null);
  });

  it("pins the CLI and setup-node, and drops an unknown protocol version", () => {
    const pinned = conformanceCiTarget(
      server({ url: "https://mcp.example.com/mcp" }),
      ["protocol"],
      "2025-06-18",
    );
    expect(pinned?.protocolVersion).toBe("2025-06-18");
    const yaml = buildConformanceWorkflow(pinned!).yaml;
    expect(yaml).toContain(`@mcpjam/cli@${CI_CLI_VERSION} conformance run`);
    expect(yaml).toContain('--protocol-version "2025-06-18"');
    expect(yaml).toMatch(/actions\/setup-node@[0-9a-f]{40} /);
    expect(
      conformanceCiTarget(
        server({ url: "https://mcp.example.com/mcp" }),
        ["protocol"],
        "2025-06-18; rm -rf /",
      )?.protocolVersion,
    ).toBeUndefined();
  });

  it("is unavailable for a stdio server", () => {
    expect(conformanceCiTarget(server({ command: "node" }), ["protocol"])).toBe(
      null,
    );
  });
});

describe("EvalsRunInCi deployment origin", () => {
  afterEach(() => {
    configState.hostedMode = false;
    delete window.__MCP_RUNTIME_CONFIG__;
  });

  it("includes MCPJAM_API_URL in the workflow on self-hosted https installs", () => {
    configState.hostedMode = true;
    window.__MCP_RUNTIME_CONFIG__ = {
      publicOrigin: "https://gcp.mcpjam.com",
    };

    render(<EvalsRunInCi projectId="proj_1" suiteId="suite_1" />);
    fireEvent.click(screen.getByTestId("evals-run-in-ci"));

    const drawer = screen.getByTestId("evals-run-in-ci-drawer");
    expect(drawer).toHaveTextContent(
      'MCPJAM_API_URL: "https://gcp.mcpjam.com/api/v1"',
    );
    expect(
      screen.getByRole("button", { name: "Copy prompt for your agent" }),
    ).toBeInTheDocument();
  });

  it("does not offer a workflow on self-hosted http installs and explains HTTPS is needed", () => {
    configState.hostedMode = true;
    window.__MCP_RUNTIME_CONFIG__ = {
      publicOrigin: "http://mcpjam.internal:6274",
    };

    render(<EvalsRunInCi projectId="proj_1" suiteId="suite_1" />);
    fireEvent.click(screen.getByTestId("evals-run-in-ci"));

    const notice = screen.getByTestId("evals-run-in-ci-https-required");
    expect(notice).toHaveTextContent("CI/CD needs an HTTPS address");
    expect(notice).toHaveTextContent("http://mcpjam.internal:6274");
    expect(notice).toHaveTextContent("restart MCPJam and reload this page");
    expect(screen.queryByText("mcpjam-evals.yml")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Copy prompt for your agent" }),
    ).not.toBeInTheDocument();
  });

  it("omits MCPJAM_API_URL on app.mcpjam.com, localhost, and non-hosted OSS installs", () => {
    configState.hostedMode = true;
    for (const origin of ["https://app.mcpjam.com", "http://localhost:6274"]) {
      window.__MCP_RUNTIME_CONFIG__ = { publicOrigin: origin };
      const { unmount } = render(
        <EvalsRunInCi projectId="proj_1" suiteId="suite_1" />,
      );
      fireEvent.click(screen.getByTestId("evals-run-in-ci"));

      const drawer = screen.getByTestId("evals-run-in-ci-drawer");
      expect(drawer).toHaveTextContent("MCPJam/inspector/actions/evals@evals-v1");
      expect(drawer).not.toHaveTextContent("MCPJAM_API_URL");
      unmount();
    }

    configState.hostedMode = false;
    window.__MCP_RUNTIME_CONFIG__ = { publicOrigin: "http://10.0.0.5:6274" };
    const { unmount } = render(
      <EvalsRunInCi projectId="proj_1" suiteId="suite_1" />,
    );
    fireEvent.click(screen.getByTestId("evals-run-in-ci"));
    expect(
      screen.queryByTestId("evals-run-in-ci-https-required"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("evals-run-in-ci-drawer")).not.toHaveTextContent(
      "MCPJAM_API_URL",
    );
    unmount();
  });
});
