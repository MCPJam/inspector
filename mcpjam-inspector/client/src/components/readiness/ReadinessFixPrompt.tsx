import type { PlacedFinding } from "@mcpjam/sdk/browser";
import { CopyFixPromptButton } from "@/components/shared/CopyFixPromptButton";

// Each of these checks identifies a concrete edit in its remediation.
// Network errors, manual decisions and model findings need investigation.
const fixableChecks = new Set([
  "claude.tools.name-length",
  "claude.tools.title-present",
  "claude.tools.free-string-operation-parameter",
  "openai.tools.descriptions",
  "openai.tools.name-length",
  "openai.tools.schemas",
  "openai.ui.mime",
  "openai.ui.domain-present",
]);

export function ReadinessFixPrompt({ entry }: { entry: PlacedFinding }) {
  const { finding } = entry;
  if (
    entry.evidenceStatus !== "established" ||
    finding.status !== "violated" ||
    !fixableChecks.has(finding.id) ||
    !finding.remediation
  )
    return null;

  const isClaude = finding.id.startsWith("claude.");
  const directory = isClaude ? "Claude" : "ChatGPT";
  // The ChatGPT checks name their subjects in the remediation. The Claude
  // checks keep tool names and dispatch parameters in structured evidence.
  const tools = isClaude ? finding.details?.tools : undefined;
  const affected = Array.isArray(tools)
    ? tools.flatMap((tool: unknown) => {
        if (typeof tool === "string") return [tool];
        if (
          tool &&
          typeof tool === "object" &&
          "name" in tool &&
          typeof tool.name === "string" &&
          "parameter" in tool &&
          typeof tool.parameter === "string"
        ) {
          return [`${tool.name} (parameter ${tool.parameter})`];
        }
        return [];
      })
    : [];
  if (isClaude && !affected.length) return null;

  const prompt = [
    `Fix this ${directory} Directory Readiness finding in the MCP server or its plugin package.`,
    `Check: ${finding.title} (${finding.id})`,
    ...(affected.length ? [`Affected tools: ${affected.join(", ")}`] : []),
    `Finding and suggested edit: ${finding.remediation}`,
    `Verify the edit with a focused test and rerun this ${directory} Readiness check.`,
  ].join("\n");
  return (
    <CopyFixPromptButton
      getPrompt={() => prompt}
      title={`Copy fix prompt for ${finding.title}`}
    />
  );
}
