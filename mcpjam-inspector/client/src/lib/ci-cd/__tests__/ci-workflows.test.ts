import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  buildCiAgentPrompt,
  buildConformanceWorkflow,
  buildEvalsWorkflow,
  ciConformanceSuites,
} from "../ci-workflows";

describe("buildEvalsWorkflow", () => {
  it("runs the suite with the MCPJAM_API_KEY secret", () => {
    const { path, yaml } = buildEvalsWorkflow({
      projectId: "proj_1",
      suiteId: "suite_1",
    });
    expect(path).toBe(".github/workflows/mcpjam-evals.yml");
    expect(yaml).toContain("api-key: ${{ secrets.MCPJAM_API_KEY }}");
    expect(yaml).toContain('project: "proj_1"');
    expect(yaml).toContain('suite: "suite_1"');
  });
});

describe("buildConformanceWorkflow", () => {
  it("checks every suite of the run and skips the token for a public server", () => {
    const { path, fileName, yaml } = buildConformanceWorkflow({
      url: "https://mcp.example.com/mcp",
      suites: ["protocol", "apps"],
      tokenHeader: null,
    });
    expect(path).toBe(".github/workflows/mcpjam-conformance.yml");
    expect(fileName).toBe("mcpjam-conformance.yml");
    const parsed = parse(yaml);
    expect(parsed.name).toBe("MCPJam conformance");
    expect(Object.keys(parsed.jobs)).toEqual(["mcp-conformance"]);
    expect(yaml).toContain('MCP_SERVER_URL: "https://mcp.example.com/mcp"');
    expect(yaml).toContain("--suite protocol\n          --suite apps");
    expect(yaml).not.toContain("MCP_SERVER_TOKEN");
  });

  it("passes the token secret and protocol version when needed", () => {
    const { path, fileName, yaml } = buildConformanceWorkflow({
      url: "https://mcp.example.com/mcp",
      suites: ["protocol"],
      protocolVersion: "2025-06-18",
      tokenHeader: "Authorization",
    });
    expect(path).toBe(".github/workflows/mcpjam-conformance-authenticated.yml");
    expect(fileName).toBe("mcpjam-conformance-authenticated.yml");
    const parsed = parse(yaml);
    expect(parsed.name).toBe("MCPJam conformance (authenticated)");
    expect(Object.keys(parsed.jobs)).toEqual(["mcp-conformance-authenticated"]);
    expect(yaml).toContain("MCP_SERVER_TOKEN: ${{ secrets.MCP_SERVER_TOKEN }}");
    expect(yaml).toContain('--access-token "$MCP_SERVER_TOKEN"');
    expect(yaml).toContain("--protocol-version \"2025-06-18\"");
    expect(parsed.jobs["mcp-conformance-authenticated"].steps[1].run).toBe(
      [
        'if [ -z "$MCP_SERVER_TOKEN" ]; then',
        '  echo "::error::Couldn\'t run conformance. Add MCP_SERVER_TOKEN to GitHub Actions secrets."',
        "  exit 1",
        "fi",
        'npx -y @mcpjam/cli@7.1.0 conformance run --url "$MCP_SERVER_URL" --suite protocol --protocol-version "2025-06-18" --access-token "$MCP_SERVER_TOKEN" --format human',
      ].join("\n"),
    );
  });
});

describe("pull request guard", () => {
  it("skips fork and Dependabot pull requests only when a secret is needed", () => {
    const evals = buildEvalsWorkflow({ projectId: "p", suiteId: "s" }).yaml;
    const target = { url: "https://mcp.example.com/mcp", suites: ["protocol"] };
    const protectedYaml = buildConformanceWorkflow({
      ...target,
      tokenHeader: "Authorization",
    }).yaml;
    const publicYaml = buildConformanceWorkflow({
      ...target,
      tokenHeader: null,
    }).yaml;
    for (const yaml of [evals, protectedYaml]) {
      expect(yaml).toContain("github.actor != 'dependabot[bot]'");
    }
    expect(publicYaml).not.toContain("dependabot");
  });

  it("sends an API key or cookie credential in its own header", () => {
    const { yaml } = buildConformanceWorkflow({
      url: "https://mcp.example.com/mcp",
      suites: ["protocol"],
      tokenHeader: "X-API-Key",
    });
    expect(yaml).toContain('--header "X-API-Key: $MCP_SERVER_TOKEN"');
    const parsed = parse(yaml);
    const run = parsed.jobs["mcp-conformance-authenticated"].steps[1].run;
    expect(run.split("\n").at(-1)).toBe(
      'npx -y @mcpjam/cli@7.1.0 conformance run --url "$MCP_SERVER_URL" --suite protocol --header "X-API-Key: $MCP_SERVER_TOKEN" --format human',
    );
    expect(yaml).not.toContain("--access-token");
  });
});

describe("buildCiAgentPrompt", () => {
  it("carries the workflow and names the secret without a value", () => {
    const workflow = buildEvalsWorkflow({ projectId: "p", suiteId: "s" });
    const prompt = buildCiAgentPrompt(workflow, "MCPJAM_API_KEY");
    expect(prompt).toContain(".github/workflows/mcpjam-evals.yml");
    expect(prompt).toContain(workflow.yaml.trimEnd());
    expect(prompt).toContain("`MCPJAM_API_KEY` GitHub secret");
    expect(prompt).not.toMatch(/ask me for/i);
  });
});

describe("ciConformanceSuites", () => {
  it("keeps suites CI can run, without OAuth sign-in", () => {
    expect(ciConformanceSuites(["oauth", "apps", "protocol"])).toEqual([
      "protocol",
      "apps",
    ]);
  });
});
