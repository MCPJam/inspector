/**
 * GitHub Actions workflows the "Run in CI/CD" drawer hands out. Each one runs
 * what the user just ran in MCPJam, on every pull request.
 */

export const CI_DOCS_URL = "https://docs.mcpjam.com/run-tests-in-ci-cd";
export const EVALS_API_KEY_SECRET = "MCPJAM_API_KEY";
export const SERVER_TOKEN_SECRET = "MCP_SERVER_TOKEN";

export type CiWorkflow = { path: string; fileName: string; yaml: string };

/** Quotes a value for YAML so names with `:` or `#` stay one string. */
function yamlString(value: string): string {
  return JSON.stringify(value);
}

export function buildEvalsWorkflow({
  projectId,
  suiteId,
}: {
  projectId: string;
  suiteId: string;
}): CiWorkflow {
  const yaml = [
    "name: MCPJam evals",
    "on: pull_request",
    "permissions:",
    "  contents: read",
    "",
    "jobs:",
    "  mcp-evals:",
    "    if: github.event.pull_request.head.repo.full_name == github.repository",
    "    runs-on: ubuntu-latest",
    "    timeout-minutes: 60",
    "    steps:",
    "      - uses: MCPJam/inspector/actions/evals@evals-v1",
    "        with:",
    `          api-key: \${{ secrets.${EVALS_API_KEY_SECRET} }}`,
    `          project: ${yamlString(projectId)}`,
    `          suite: ${yamlString(suiteId)}`,
    "",
  ].join("\n");
  return {
    path: ".github/workflows/mcpjam-evals.yml",
    fileName: "mcpjam-evals.yml",
    yaml,
  };
}

/** Suites `mcpjam conformance run` can check without a person signing in. */
const CI_CONFORMANCE_SUITES = ["protocol", "apps", "tasks"] as const;

export function ciConformanceSuites(suiteKinds: readonly string[]): string[] {
  return CI_CONFORMANCE_SUITES.filter((suite) => suiteKinds.includes(suite));
}

export function buildConformanceWorkflow({
  url,
  suites,
  protocolVersion,
  needsToken,
}: {
  url: string;
  suites: readonly string[];
  protocolVersion?: string;
  needsToken: boolean;
}): CiWorkflow {
  const args = [
    'npx -y @mcpjam/cli@latest conformance run --url "$MCP_SERVER_URL"',
    ...suites.map((suite) => `--suite ${suite}`),
    ...(protocolVersion ? [`--protocol-version ${protocolVersion}`] : []),
    ...(needsToken ? [`--access-token "$${SERVER_TOKEN_SECRET}"`] : []),
    "--format human",
  ];
  const yaml = [
    "name: MCPJam conformance",
    "on: pull_request",
    "permissions: {}",
    "",
    "jobs:",
    "  mcp-conformance:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/setup-node@v4",
    "        with:",
    "          node-version: '24'",
    "      - name: Run MCPJam conformance",
    "        env:",
    `          MCP_SERVER_URL: ${yamlString(url)}`,
    ...(needsToken
      ? [
          `          ${SERVER_TOKEN_SECRET}: \${{ secrets.${SERVER_TOKEN_SECRET} }}`,
        ]
      : []),
    `        run: ${args.join(" ")}`,
    "",
  ].join("\n");
  return {
    path: ".github/workflows/mcpjam-conformance.yml",
    fileName: "mcpjam-conformance.yml",
    yaml,
  };
}
