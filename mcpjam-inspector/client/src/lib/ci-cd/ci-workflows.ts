import type { McpProtocolVersion } from "@mcpjam/sdk/browser";

/**
 * GitHub Actions workflows the "Run in CI/CD" drawer hands out. Each one runs
 * what the user just ran in MCPJam, on every pull request.
 */

export const CI_DOCS_URL = "https://docs.mcpjam.com/run-tests-in-ci-cd";
export const EVALS_API_KEY_SECRET = "MCPJAM_API_KEY";
export const SERVER_TOKEN_SECRET = "MCP_SERVER_TOKEN";
/** Pinned because the conformance job holds the server's token. */
export const CI_CLI_VERSION = "7.1.0";
const SETUP_NODE_ACTION =
  "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4";

/** Where the server reads its credential. Authorization takes a bearer token. */
export type ServerTokenHeader = "Authorization" | "X-API-Key" | "Cookie";

export type CiWorkflow = { path: string; fileName: string; yaml: string };

/** Quotes a value for YAML so names with `:` or `#` stay one string. */
function yamlString(value: string): string {
  return JSON.stringify(value);
}

/** GitHub withholds secrets from fork and Dependabot pull requests. */
function pullRequestAccessStep(check: string, secret: string): string[] {
  return [
    "      - name: Check pull request access",
    "        if: >-",
    "          github.event.pull_request.head.repo.full_name != github.repository ||",
    "          github.actor == 'dependabot[bot]'",
    "        run: |",
    `          echo "::error::Couldn't run ${check}. This workflow doesn't use ${secret} on fork or Dependabot pull requests. Run the check from a branch in this repository."`,
    "          exit 1",
  ];
}

export function buildEvalsWorkflow({
  projectId,
  suiteId,
  apiUrl,
}: {
  projectId: string;
  suiteId: string;
  apiUrl?: string;
}): CiWorkflow {
  const yaml = [
    "name: MCPJam evals",
    "on: pull_request",
    "permissions:",
    "  contents: read",
    "",
    "jobs:",
    "  mcp-evals:",
    "    runs-on: ubuntu-latest",
    "    timeout-minutes: 60",
    "    steps:",
    ...pullRequestAccessStep("evals", EVALS_API_KEY_SECRET),
    "      - uses: MCPJam/inspector/actions/evals@evals-v1",
    ...(apiUrl
      ? ["        env:", `          MCPJAM_API_URL: ${yamlString(apiUrl)}`]
      : []),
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
  tokenHeader,
}: {
  url: string;
  suites: readonly string[];
  protocolVersion?: McpProtocolVersion;
  tokenHeader: ServerTokenHeader | null;
}): CiWorkflow {
  const fileName = tokenHeader
    ? "mcpjam-conformance-authenticated.yml"
    : "mcpjam-conformance.yml";
  const tokenArgs =
    tokenHeader === "Authorization"
      ? [`--access-token "$${SERVER_TOKEN_SECRET}"`]
      : tokenHeader
        ? [`--header "${tokenHeader}: $${SERVER_TOKEN_SECRET}"`]
        : [];
  const args = [
    `npx -y @mcpjam/cli@${CI_CLI_VERSION} conformance run --url "$MCP_SERVER_URL"`,
    ...suites.map((suite) => `--suite ${suite}`),
    ...(protocolVersion ? [`--protocol-version "${protocolVersion}"`] : []),
    ...tokenArgs,
    "--format human",
  ];
  const yaml = [
    tokenHeader
      ? "name: MCPJam conformance (authenticated)"
      : "name: MCPJam conformance",
    "on: pull_request",
    "permissions: {}",
    "",
    "jobs:",
    tokenHeader ? "  mcp-conformance-authenticated:" : "  mcp-conformance:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    ...(tokenHeader
      ? pullRequestAccessStep("conformance", SERVER_TOKEN_SECRET)
      : []),
    `      - uses: ${SETUP_NODE_ACTION}`,
    "        with:",
    "          node-version: '24'",
    "      - name: Run MCPJam conformance",
    "        env:",
    ...(tokenHeader
      ? [
          `        # Save the server's token as the ${SERVER_TOKEN_SECRET} repository secret.`,
        ]
      : []),
    `          MCP_SERVER_URL: ${yamlString(url)}`,
    ...(tokenHeader
      ? [
          `          ${SERVER_TOKEN_SECRET}: \${{ secrets.${SERVER_TOKEN_SECRET} }}`,
        ]
      : []),
    ...(tokenHeader
      ? [
          "        run: |-",
          `          if [ -z "$${SERVER_TOKEN_SECRET}" ]; then`,
          `            echo "::error::Couldn't run conformance. Add ${SERVER_TOKEN_SECRET} to GitHub Actions secrets."`,
          "            exit 1",
          "          fi",
          `          ${args.join(" ")}`,
        ]
      : ["        run: >-", ...args.map((arg) => `          ${arg}`)]),
    "",
  ].join("\n");
  return {
    path: `.github/workflows/${fileName}`,
    fileName,
    yaml,
  };
}

/** A prompt that hands the workflow to a coding agent working in the repository. */
export function buildCiAgentPrompt(
  workflow: CiWorkflow,
  secret: string | null,
): string {
  const secretNote = secret
    ? ` Check that the \`${secret}\` GitHub secret exists as a repository or organization secret this repository can use (\`gh secret list\`, then \`gh api --paginate repos/{owner}/{repo}/actions/organization-secrets\`). If it is in neither, tell me to add it under the repository's Settings, Secrets and variables, Actions. Never ask for, print or commit its value.`
    : "";
  return [
    `Add this GitHub Actions workflow at \`${workflow.path}\`, commit it on a new branch, and open a pull request.${secretNote}`,
    "",
    "```yaml",
    workflow.yaml.trimEnd(),
    "```",
    "",
  ].join("\n");
}
