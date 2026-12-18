import { openaiPolicySource } from "../manifest.js";
import { selectPluginMcpServerMap } from "../../plugin-bundle/mcp-config.js";
import { resolveContainedPath } from "../../plugin-bundle/paths.js";
import type { OpenAIPackageAsset } from "../package/reader.js";
import type { OpenAIPackageManifest } from "../package/reader.js";
import { HTTPS_URL } from "../portal-codes/define.js";
import {
  notEvaluated,
  satisfied,
  violated,
  type OpenAICheckDefinition,
  type OpenAICheckStamp,
} from "./helpers.js";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

function extension(value: Record<string, unknown>) {
  return record(record(value.extensions)["com.openai"]);
}

function https(value: unknown) {
  return (
    typeof value === "string" && HTTPS_URL.test(value) && URL.canParse(value)
  );
}

function nonempty(value: unknown) {
  return typeof value === "string" && value.trim().length > 0;
}

function servers(manifest: OpenAIPackageManifest) {
  const selected = selectPluginMcpServerMap(
    manifest.mcpConfig?.document ??
      (manifest.location.path === "plugin.json" ? undefined : manifest.raw?.mcpServers)
  );
  return selected.ok ? selected.servers.map(s => record(s.config)) : [];
}

export function packageNeedsSignIn(manifest?: OpenAIPackageManifest) {
  if (!manifest) return undefined;
  const types = servers(manifest).map(
    (server) => record(extension(server).auth).type
  );
  if (types.length && types.every((type) => type === "none")) return false;
  if (
    types.length &&
    types.every((type) => type === "oauth" || type === "mixed")
  )
    return true;
  return undefined;
}

function serverProblems(server: Record<string, unknown>) {
  const problems: string[] = [];
  if (!https(server.url)) problems.push("Use an HTTPS server URL.");
  if (
    server.headers !== undefined &&
    (!server.headers ||
      typeof server.headers !== "object" ||
      Array.isArray(server.headers) ||
      Object.keys(server.headers).length)
  ) {
    problems.push("Remove server headers from the public package.");
  }
  const auth = record(extension(server).auth);
  if (auth.type === "none") return problems;
  if (auth.type !== "oauth" && auth.type !== "mixed") {
    problems.push(
      "Set extensions.com.openai.auth.type to none, oauth or mixed. Public submissions do not support API keys or fixed tokens."
    );
    return problems;
  }
  if (!https(auth.authorizationUrl) || !https(auth.tokenUrl)) {
    problems.push(
      "Set HTTPS authorizationUrl and tokenUrl in auth, even when discovery is available."
    );
  }
  const client = record(auth.client);
  switch (client.mode) {
    case "provided":
      if (!nonempty(client.clientId))
        problems.push("Add client.clientId for the registered client.");
      break;
    case "dcr":
      if (!https(auth.registrationUrl))
        problems.push("Set an HTTPS registrationUrl for dynamic registration.");
      break;
    case "cimd":
      if (Object.keys(client).length !== 1)
        problems.push("Keep only mode in the CIMD client object.");
      break;
    default:
      problems.push("Set auth.client.mode to provided, dcr or cimd.");
  }
  return problems;
}

// The private importer and draft upload accept more than public review does.
export function checkPublicPackage(
  manifest: OpenAIPackageManifest,
  assets: readonly OpenAIPackageAsset[],
  stamp: OpenAICheckStamp
) {
  const definition: OpenAICheckDefinition = {
    id: "openai.package.public-submission",
    title: "The ZIP declares public MCP access and required listing fields",
    lane: "plugin-package",
    class: "required",
    source: openaiPolicySource(
      "deploy/submission",
      "Configure authentication for submission and listing metadata"
    ),
    provenance: "static",
    intrusiveness: "passive",
  };
  const doc = manifest.resolvedManifest ?? manifest.raw ?? {};
  const ui = record(extension(doc).interface ?? doc.interface);
  const entries = servers(manifest);
  const problems = entries.flatMap((entry, i) =>
    serverProblems(entry).map(
      (reason) => "MCP server " + (i + 1) + ": " + reason
    )
  );
  if (manifest.mcpConfig && manifest.mcpConfig.document.mcpServers === undefined) {
    problems.push("Wrap the MCP server declarations in a top-level mcpServers object.");
  }
  if (!entries.length)
    problems.push("Include the remote MCP server in the initial ZIP.");
  if (!nonempty(ui.category)) problems.push("Choose a listing category.");
  if (!nonempty(ui.developerName))
    problems.push("Enter the publisher’s developer name.");
  for (const key of ["logo", "composerIcon", "logoDark", "composerIconDark"]) {
    const ref = ui[key];
    if (ref === undefined) continue;
    const resolved = typeof ref === "string" && resolveContainedPath("", ref);
    if (!resolved || !resolved.ok || !assets.some(asset => asset.path === resolved.path)) {
      problems.push("Include the image referenced by " + key + " in the ZIP.");
    }
  }
  if (manifest.location.path !== "plugin.json") {
    if (manifest.mcpConfig?.path !== ".mcp.json" ||
        typeof manifest.raw?.mcpServers !== "string") {
      problems.push("Set mcpServers to ./.mcp.json and include that file at the Codex plugin root.");
    }
    if (!nonempty(ui.logo))
      problems.push("Add a primary listing logo before submission.");
    if (!Array.isArray(ui.capabilities))
      problems.push("Set capabilities to an array. Use [] for none.");
    if (!nonempty(ui.composerIcon))
      problems.push("Add a composerIcon to the Codex package.");
  }
  if (!problems.length && !nonempty(ui.logo)) {
    return notEvaluated(
      definition,
      stamp,
      "Add a primary icon to the ZIP or confirm it in the OpenAI dashboard."
    );
  }
  return problems.length
    ? violated(definition, stamp, problems.join(" "), { problems })
    : satisfied(definition, stamp, { servers: entries.length });
}
