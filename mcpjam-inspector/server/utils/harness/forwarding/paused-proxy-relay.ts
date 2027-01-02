import type { HarnessMcpJson } from "../mcp-config.js";
import { relayCodes } from "../client-readiness.js";
import { MAX_SEALED_PLAINTEXT_BYTES } from "../harness-proxy-limits.js";

function isRelayProxyEntry(entry: HarnessMcpJson["mcpServers"][string]) {
  if (entry.type !== "http" || !URL.canParse(entry.url)) return false;
  const url = new URL(entry.url);
  return url.protocol === "https:" && url.searchParams.has("k") &&
    entry.headers?.["X-MCPJam-Proxy-Token"]?.startsWith("mcpjps3.");
}

export function hasOnlyRelayProxyEntries(servers: HarnessMcpJson["mcpServers"]) {
  const entries = Object.values(servers);
  return entries.length > 0 && entries.every(isRelayProxyEntry);
}

export const pausedProxyRelaySource = `
async function mcpjamOpenPausedMcpRelay(config, observeList) {
  const entries = Object.entries(config).filter(([, entry]) =>
    entry.type === "http" && (observeList || entry.headers?.["X-MCPJam-Proxy-Token"]?.startsWith("mcpjps3.") &&
    new URL(entry.url).protocol === "https:" && new URL(entry.url).searchParams.has("k")));
  if (!entries.length) return;
  const [{ createServer, request: plainRequest }, { request }, { randomUUID }] = await Promise.all([
    import("node:http"), import("node:https"), import("node:crypto"),
  ]);
  const paths = new Map(entries.map(([key]) => ["/" + randomUUID(), key]));
  const current = new Map(entries);
  const relay = createServer((req, res) => {
    const entry = current.get(paths.get(req.url));
    if (!entry || !["GET", "HEAD", "POST", "DELETE"].includes(req.method)) {
      res.writeHead(entry ? 405 : 404).end();
      return;
    }
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) =>
      name.startsWith("mcp-") || ["accept", "content-type", "content-length", "last-event-id"].includes(name)));
    const observe = observeList?.(req, paths.get(req.url));
    const send = entry.url.startsWith("http:") ? plainRequest : request;
    const upstream = send(entry.url, { method: req.method, headers: { ...headers, ...entry.headers } }, reply => {
      observe?.(reply);
      const headers = Object.fromEntries(Object.entries(reply.headers).filter(([name]) =>
        !["connection", "keep-alive", "transfer-encoding", "upgrade"].includes(name)));
      res.writeHead(reply.statusCode, headers);
      reply.on("error", () => res.destroy());
      reply.pipe(res);
    });
    upstream.on("error", error => {
      if (res.headersSent || res.destroyed) return res.destroy();
      const relayCode = ${JSON.stringify(relayCodes)}.includes(error.code) ? error.code : "UNKNOWN";
      observe?.({ statusCode: 502, relayCode });
      res.writeHead(502).end();
    });
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  });
  await new Promise((resolve, reject) => {
    relay.once("error", reject);
    relay.listen(0, "127.0.0.1", resolve);
  });
  relay.unref();
  const address = "http://127.0.0.1:" + relay.address().port;
  const local = Object.fromEntries(Array.from(paths, ([path, key]) => [
    key, { type: "http", url: address + path },
  ]));
  return {
    config: local,
    rotate: (refreshed) => {
      for (const key of current.keys()) current.set(key, refreshed[key]);
      return { ...refreshed, ...local };
    },
    close: () => {
      relay.close();
      relay.closeAllConnections();
    },
  };
}
`;

export const proxyRelayValidationSource = `
function mcpjamValidateProxyRelayRefresh(prior, refreshed) {
  const keys = Object.keys(prior).sort();
  if (!refreshed || typeof refreshed !== "object" || Array.isArray(refreshed) ||
      JSON.stringify(Object.keys(refreshed).sort()) !== JSON.stringify(keys))
    throw new Error("Server set changed");
  const token = "X-MCPJam-Proxy-Token";
  const correlation = "X-MCPJam-Scope-Step-Up-Correlation";
  const query = "mcpjam-scope-step-up-correlation";
  const destination = (value) => {
    const url = new URL(value);
    url.searchParams.delete(query);
    return url.href;
  };
  for (const key of keys) {
    const entry = refreshed[key];
    const credential = entry?.headers?.[token];
    if (entry?.type !== "http" || typeof entry.url !== "string" ||
        destination(entry.url) !== destination(prior[key].url) ||
        typeof credential !== "string" || !credential.startsWith("mcpjps3.") ||
        credential.length > ${2 * MAX_SEALED_PLAINTEXT_BYTES} ||
        Object.keys(entry.headers).some(name => name !== token && name !== correlation) ||
        (entry.headers[correlation] ?? null) !== new URL(entry.url).searchParams.get(query))
      throw new Error("Invalid proxy configuration");
  }
}
`;

export const proxyRefreshControlSource = `      case "mcpjam-refresh-mcp": {
        let ok = false;
        try {
          if (typeof msg.id !== "string" || msg.id.length > 64 || !mcpjamRefreshNativeMcp) throw new Error("Unavailable");
          await mcpjamRefreshNativeMcp(msg.servers);
          ok = true;
        } catch {
          // The host receives a refusal; do not leak configuration or resume.
          ok = false;
        }
        sendControl(ws, { type: "mcpjam-mcp-refreshed", id: msg.id, ok });
        return;
      }
`;
