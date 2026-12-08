export const claudeProxyRelaySource = `
async function mcpjamOpenPausedMcpRelay(config) {
  const entries = Object.entries(config).filter(([, entry]) =>
    entry.type === "http" && entry.headers?.["X-MCPJam-Proxy-Token"]?.startsWith("mcpjps3.") &&
    new URL(entry.url).protocol === "https:" && new URL(entry.url).searchParams.has("k"));
  if (!entries.length) return;
  const [{ createServer }, { request }, { randomUUID }] = await Promise.all([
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
    const upstream = request(entry.url, { method: req.method, headers: { ...headers, ...entry.headers } }, reply => {
      const headers = Object.fromEntries(Object.entries(reply.headers).filter(([name]) =>
        !["connection", "keep-alive", "transfer-encoding", "upgrade"].includes(name)));
      res.writeHead(reply.statusCode, headers);
      reply.on("error", () => res.destroy());
      reply.pipe(res);
    });
    upstream.on("error", () => res.headersSent ? res.destroy() : res.writeHead(502).end());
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
