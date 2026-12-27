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
    expect(yaml).not.toContain("MCPJAM_API_URL");
  });

  it("includes MCPJAM_API_URL on the evals action step when apiUrl is provided", () => {
    const { yaml } = buildEvalsWorkflow({
      projectId: "proj_1",
      suiteId: "suite_1",
      apiUrl: "https://gcp.mcpjam.com/api/v1",
    });
    const parsed = parse(yaml);
    const evalStep = parsed.jobs["mcp-evals"].steps[1];
    expect(evalStep.uses).toBe("MCPJam/inspector/actions/evals@evals-v1");
    expect(evalStep.env).toEqual({
      MCPJAM_API_URL: "https://gcp.mcpjam.com/api/v1",
    });
    expect(evalStep.with).toEqual({
      "api-key": "${{ secrets.MCPJAM_API_KEY }}",
      project: "proj_1",
      suite: "suite_1",
    });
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
    expect(parsed.jobs["mcp-conformance"].if).toBeUndefined();
    expect(parsed.jobs["mcp-conformance"].steps).toHaveLength(2);
    expect(yaml).not.toContain("dependabot");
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
    expect(parsed.jobs["mcp-conformance-authenticated"].steps[2].run).toBe(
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
  it("fails the authenticated check before using secrets on fork and Dependabot pull requests", () => {
    const { yaml } = buildConformanceWorkflow({
      url: "https://mcp.example.com/mcp",
      suites: ["protocol"],
      tokenHeader: "Authorization",
    });
    const { jobs } = parse(yaml);
    const job = jobs["mcp-conformance-authenticated"];
    expect(job.if).toBeUndefined();
    const [guard, setup, run] = job.steps;
    expect(guard).toEqual({
      name: "Check pull request access",
      if: "github.event.pull_request.head.repo.full_name != github.repository || github.actor == 'dependabot[bot]'",
      run: `echo "::error::Couldn't run conformance. This workflow doesn't use MCP_SERVER_TOKEN on fork or Dependabot pull requests. Run the check from a branch in this repository."\nexit 1\n`,
    });
    expect(setup.uses).toMatch(/^actions\/setup-node@/);
    expect(run.name).toBe("Run MCPJam conformance");
    expect(run.if).toBeUndefined();
  });

  it("fails the Evals check before using secrets on fork and Dependabot pull requests", () => {
    const { yaml } = buildEvalsWorkflow({ projectId: "p", suiteId: "s" });
    const job = parse(yaml).jobs["mcp-evals"];
    expect(job.if).toBeUndefined();
    const [guard, run] = job.steps;
    expect(guard).toEqual({
      name: "Check pull request access",
      if: "github.event.pull_request.head.repo.full_name != github.repository || github.actor == 'dependabot[bot]'",
      run: `echo "::error::Couldn't run evals. This workflow doesn't use MCPJAM_API_KEY on fork or Dependabot pull requests. Run the check from a branch in this repository."\nexit 1\n`,
    });
    expect(run.uses).toBe("MCPJam/inspector/actions/evals@evals-v1");
    expect(run.if).toBeUndefined();
  });

  it("sends an API key or cookie credential in its own header", () => {
    const { yaml } = buildConformanceWorkflow({
      url: "https://mcp.example.com/mcp",
      suites: ["protocol"],
      tokenHeader: "X-API-Key",
    });
    expect(yaml).toContain('--header "X-API-Key: $MCP_SERVER_TOKEN"');
    const parsed = parse(yaml);
    const run = parsed.jobs["mcp-conformance-authenticated"].steps[2].run;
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
