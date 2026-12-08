import type { HarnessV1 } from "@ai-sdk/harness";

import type { HarnessMcpJson } from "../mcp-config.js";
import { withForwardingResume } from "./bridge-refresh.js";
import { claudeProxyRelaySource } from "./claude-proxy-relay.js";
import {
  HARNESS_TOOL_CATALOG_QUERY,
  MAX_SEALED_PLAINTEXT_BYTES,
} from "../harness-proxy-limits.js";
const marker = "mcpjamRefreshNativeMcp";

/** Refresh the paused query without changing its prompt, replay cursor or tools. */
export function patchClaudeForwardingResume(source: string): string {
  if (source.includes(`var ${marker};`)) return source;
  const turn = "async function runTurn(start, turn) {";
  const control = '      case "abort":';
  const queryStart = "  const q = ";
  const queryEnd = "  gracefulAbort = () => {";
  const cleanup = "    gracefulAbort = void 0;";
  if (
    ![turn, control, queryStart, queryEnd, cleanup].every((needle) =>
      source.includes(needle),
    )
  )
    throw new Error(
      "Claude bridge does not support forwarding configuration refresh.",
    );
  return source
    .replace(turn, `${claudeProxyRelaySource}\nvar ${marker};\n${turn}`)
    .replace(
      control,
      `      case "mcpjam-refresh-mcp": {
        let ok = false;
        try {
          if (typeof msg.id !== "string" || msg.id.length > 64 || !${marker}) throw new Error("Unavailable");
          await ${marker}(msg.servers);
          ok = true;
        } catch {
          // The host receives a refusal; do not leak configuration or resume.
          ok = false;
        }
        sendControl(ws, { type: "mcpjam-mcp-refreshed", id: msg.id, ok });
        return;
      }
${control}`,
    )
    .replace(queryStart, `  const pausedMcpRelay = await mcpjamOpenPausedMcpRelay(mcpServers);
  if (pausedMcpRelay) Object.assign(mcpServers, pausedMcpRelay.config);
  let q;
  try {
  q = `)
    .replace(
      queryEnd,
      `  } catch (error) {
    pausedMcpRelay?.close();
    throw error;
  }
  const refreshNativeMcp = async (servers) => {
    const keys = Object.keys(start.mcpServers ?? {}).sort();
    if (!servers || typeof servers !== "object" || Array.isArray(servers) ||
        JSON.stringify(Object.keys(servers).sort()) !== JSON.stringify(keys)) throw new Error("Server set changed");
    const refreshed = { ...mcpServers };
    // A forwarded URL may name a newer tool catalog; that version is the only
    // part of it a refresh may change.
    const withoutCatalog = (url) => { const parsed = new URL(url); parsed.searchParams.delete("${HARNESS_TOOL_CATALOG_QUERY}"); return parsed.href; };
    const hasSessionEnvelopeHeaders = (headers) => headers && typeof headers === "object" && !Array.isArray(headers) &&
      Object.keys(headers).length === 2 && headers.Connection === "close" &&
      typeof headers["X-MCPJam-Proxy-Token"] === "string" &&
      headers["X-MCPJam-Proxy-Token"].startsWith("mcpjps4.") &&
      headers["X-MCPJam-Proxy-Token"].length <= ${2 * MAX_SEALED_PLAINTEXT_BYTES};
    for (const key of keys) {
      const entry = servers[key];
      const prior = start.mcpServers[key];
      if (hasSessionEnvelopeHeaders(prior.headers)) {
        const header = "X-MCPJam-Proxy-Token";
        if (entry?.type !== "http" || typeof entry.url !== "string" || typeof prior.url !== "string" ||
            !hasSessionEnvelopeHeaders(entry.headers) || entry.headers[header] !== prior.headers[header] ||
            withoutCatalog(entry.url) !== withoutCatalog(prior.url)) throw new Error("Invalid session configuration");
        refreshed[key] = { ...prior, url: entry.url };
        continue;
      }
      if (prior.headers?.["X-MCPJam-Proxy-Token"]?.startsWith("mcpjps3.")) {
        const header = "X-MCPJam-Scope-Step-Up-Correlation";
        const query = "mcpjam-scope-step-up-correlation";
        const withoutCorrelation = (url) => { const parsed = new URL(withoutCatalog(url)); parsed.searchParams.delete(query); return parsed.href; };
        const credential = entry?.headers?.["X-MCPJam-Proxy-Token"];
        if (entry?.type !== "http" || typeof credential !== "string" || !credential.startsWith("mcpjps3.") ||
            credential.length > ${2 * MAX_SEALED_PLAINTEXT_BYTES} || withoutCorrelation(entry.url) !== withoutCorrelation(prior.url) ||
            Object.keys(entry.headers).some(name => name !== header && name !== "X-MCPJam-Proxy-Token") ||
            (entry.headers[header] ?? null) !== new URL(entry.url).searchParams.get(query)) throw new Error("Invalid proxy configuration");
        refreshed[key] = { ...prior, url: entry.url, headers: entry.headers };
        continue;
      }
      if (entry?.type !== "http" || typeof entry.url !== "string" || withoutCatalog(entry.url) !== withoutCatalog(prior.url) ||
          !entry.headers || Object.keys(entry.headers).length !== 2 ||
          entry.headers.Connection !== "close" ||
          typeof entry.headers["X-MCPJam-Forwarding-Context"] !== "string" ||
          entry.headers["X-MCPJam-Forwarding-Context"].length > ${2 * MAX_SEALED_PLAINTEXT_BYTES}) throw new Error("Invalid forwarding configuration");
      refreshed[key] = { ...prior, url: entry.url, headers: entry.headers };
    }
    let expired = false;
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        expired = true;
        reject(new Error("MCP refresh timed out"));
      }, 30_000);
    });
    const connect = async () => {
      const live = pausedMcpRelay?.rotate(refreshed) ?? refreshed;
      const result = await q.setMcpServers(live);
      if (Object.keys(result.errors ?? {}).length) throw new Error("MCP refresh failed");
      while (!expired && keys.length) {
        const statuses = await q.mcpServerStatus();
        const expected = keys.map(key => statuses.find(server => server.name === key)?.status);
        if (expected.every(status => status === "connected")) return;
        if (expected.some(status => status !== undefined && status !== "pending" && status !== "connected"))
          throw new Error("MCP refresh failed");
        if (!expired) await new Promise(resolve => setTimeout(resolve, 100));
      }
    };
    try {
      await Promise.race([connect(), deadline]);
      Object.assign(mcpServers, pausedMcpRelay ? { ...refreshed, ...pausedMcpRelay.config } : refreshed);
    } finally {
      clearTimeout(timer);
    }
  };
  ${marker} = refreshNativeMcp;
${queryEnd}`,
    )
    .replace(
      cleanup,
      `${cleanup}\n    if (${marker} === refreshNativeMcp) ${marker} = void 0;\n    pausedMcpRelay?.close();`,
    );
}


export function withClaudeForwardingResume<T extends HarnessV1>(
  harness: T, servers: HarnessMcpJson["mcpServers"], policyDigest: string,
): T {
  return withForwardingResume(harness, servers, policyDigest, patchClaudeForwardingResume);
}
