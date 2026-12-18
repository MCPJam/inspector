import { pausedProxyRelaySource } from "./forwarding/paused-proxy-relay.js";

// Claude reports connected + [] even when tools/list failed. Observe the
// query's own JSON-RPC exchange; never infer success from another client.
const monitoredTurn = String.raw`
async function runMonitoredTurn(start, turn) {
  const pages = new Map();
  // QA only: give the ungated client only the relay endpoints, never the original URLs.
  if (start.env?.MCPJAM_WAIT_FOR_TOOLS !== "1") {
    const relay = await mcpjamOpenPausedMcpRelay(start.mcpServers ?? {}, observeList);
    try {
      return await runTurn({ ...start, mcpServers: relay?.config ?? {} }, turn);
    } finally {
      relay?.close();
    }
  }
  function observeList(req, key) {
    if (req.method !== "POST" || turn.released) return;
    let body = "";
    req.on("data", chunk => { if (body.length < 65536) body += chunk; });
    return reply => {
      let call;
      try { call = JSON.parse(body); } catch { return; }
      if (call?.method === "initialize") {
        if (reply.statusCode !== 200) pages.set(key, { httpStatus: reply.statusCode, relayCode: reply.relayCode });
        return;
      }
      if (call?.method !== "tools/list") return;
      const previous = pages.get(key);
      const page = { count: 0, complete: false };
      pages.set(key, page);
      if (reply.statusCode !== 200) {
        page.failed = true;
        page.httpStatus = reply.statusCode;
        page.relayCode = reply.relayCode;
        return;
      }
      if (call.params?.cursor != null) {
        if (previous?.cursor !== call.params.cursor) return;
        page.count = previous.count;
      }
      let buffer = "";
      const read = text => {
        let response;
        try { response = JSON.parse(text); } catch { return; }
        if (response?.id !== call.id || response.jsonrpc !== "2.0") return;
        if (response.error || !Array.isArray(response.result?.tools)) {
          page.failed = true;
          if (Number.isSafeInteger(response.error?.code)) page.rpcCode = response.error.code;
          return;
        }
        page.count += response.result.tools.length;
        page.cursor = response.result.nextCursor;
        page.complete = !page.cursor;
      };
      const sse = reply.headers["content-type"]?.startsWith("text/event-stream");
      reply.on("data", chunk => {
        if (buffer.length > 32 * 1024 * 1024 || page.complete) return;
        buffer += chunk;
        if (!sse) return;
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop();
        for (const frame of frames) read(frame.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5)).join("\n"));
      });
      if (!sse) reply.on("end", () => read(buffer));
    };
  }
  const relay = await mcpjamOpenPausedMcpRelay(start.mcpServers ?? {}, observeList);
  turn.pages = pages;
  turn.input = Promise.withResolvers();
  const aborted = Promise.withResolvers();
  turn.stopWaiting = aborted.promise;
  const stop = () => aborted.resolve(false);
  turn.abortSignal.addEventListener("abort", stop, { once:true });
  try {
    return await runTurn({ ...start, mcpServers: { ...start.mcpServers, ...relay?.config } }, turn);
  } finally {
    turn.abortSignal.removeEventListener("abort", stop);
    turn.input.resolve(false);
    relay?.close();
  }
}
`;

const waitForTools = `  if (turn.input) {
    const stop = () => q.close();
    turn.abortSignal.addEventListener("abort", stop, { once:true });
    try {
      let prior;
      for (;;) {
        turn.abortSignal.throwIfAborted();
        const rows = await q.mcpServerStatus();
        const servers = Object.keys(mcpServers).map(name => {
          const row = rows.find(row => row.name === name);
          const page = turn.pages.get(name);
          const listed = Array.isArray(row?.tools) && (mcpServers[name].type === "sdk" ||
            (page?.complete === true && (page.count === 0 || row.tools.length > 0)));
          return { name, status: page?.failed ? "failed" : row?.status ?? "pending", listed,
            httpStatus: page?.httpStatus, rpcCode: page?.rpcCode, relayCode: page?.relayCode };
        });
        const snapshot = JSON.stringify(servers);
        if (snapshot !== prior) {
          prior = snapshot;
          const id = "mcpjam:inventory";
          const result = turn.requestToolResult(id);
          emit({type:"raw",rawValue:{type:id,servers}});
          const { output } = await Promise.race([result, turn.stopWaiting]);
          turn.abortSignal.throwIfAborted();
          if (output === false) throw new Error("MCP startup failed: " + Object.keys(mcpServers).join(", "));
          if (output !== null) {
            turn.released = true;
            turn.input.resolve(output);
            break;
          }
        }
        await new Promise(resolve => setTimeout(resolve,100));
      }
    } catch (error) {
      if (!turn.abortSignal.aborted) q.close();
      throw error;
    } finally {
      turn.abortSignal.removeEventListener("abort", stop);
    }
  }
`;

export function patchClaudeReadiness(source: string) {
  const prompt = "    prompt: queryInput.input,";
  const opened = "  gracefulAbort = () => {";
  const start = "onStart: runTurn,";
  if (
    source.includes("onStart: runMonitoredTurn,") &&
    source.includes(waitForTools)
  )
    return source;
  if (
    [prompt, opened, start].some((anchor) => source.split(anchor).length !== 2)
  )
    throw new Error("Claude Code query startup changed. Requalify the bridge.");
  return (
    source
      .replace(start, "onStart: runMonitoredTurn,")
      .replace(
        prompt,
        `    prompt: !turn.input ? queryInput.input : (async function* () {
      const text = await turn.input.promise;
      if (text === false || turn.abortSignal.aborted) return;
      let first = true;
      for await (const input of queryInput.input) {
        if (first && typeof text === "string") input.message.content = [{type:"text",text}];
        first = false;
        yield input;
      }
    })(),`,
      )
      .replace(opened, waitForTools + opened) +
    monitoredTurn +
    pausedProxyRelaySource
  );
}
