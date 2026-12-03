import { describe, expect, it } from "vitest";
import {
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
    const { yaml } = buildConformanceWorkflow({
      url: "https://mcp.example.com/mcp",
      suites: ["protocol", "apps"],
      needsToken: false,
    });
    expect(yaml).toContain('MCP_SERVER_URL: "https://mcp.example.com/mcp"');
    expect(yaml).toContain("--suite protocol --suite apps");
    expect(yaml).not.toContain("MCP_SERVER_TOKEN");
  });

  it("passes the token secret and protocol version when needed", () => {
    const { yaml } = buildConformanceWorkflow({
      url: "https://mcp.example.com/mcp",
      suites: ["protocol"],
      protocolVersion: "2025-06-18",
      needsToken: true,
    });
    expect(yaml).toContain("MCP_SERVER_TOKEN: ${{ secrets.MCP_SERVER_TOKEN }}");
    expect(yaml).toContain('--access-token "$MCP_SERVER_TOKEN"');
    expect(yaml).toContain("--protocol-version 2025-06-18");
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
