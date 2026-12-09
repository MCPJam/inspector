// Loaded only by the isolated next start process in the auth smoke test.
const realFetch = globalThis.fetch;
const claimed = new Set();
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname === "slack.com") {
    if (url.pathname === "/api/reactions.get") {
      const ts = url.searchParams.get("timestamp");
      const originalTs = ts.split(".")[0] + ".000011";
      const proposal = ts.endsWith(".000012");
      return Response.json({
        ok: true,
        channel: "C123",
        type: "message",
        message: proposal
          ? {
              ts,
              thread_ts: originalTs,
              user: "fixture-bot",
              bot_id: "B123",
              text:
                "React with ✅ to promote MCP to production.\n<https://team.slack.com/archives/C123/p" +
                originalTs.replace(".", "") +
                ">",
              reactions: [
                { name: "white_check_mark", users: ["fixture-operator"] }
              ]
            }
          : {
              user: "fixture-operator",
              ts,
              text:
                ts === originalTs
                  ? "<@fixture-bot> ship the staged MCP build please"
                  : "<@fixture-bot> could you please promote the MCP server to production?"
            }
      });
    }
    if (url.pathname === "/api/reactions.add") {
      const ts = new URLSearchParams(await new Request(input, init).text()).get(
        "timestamp"
      );
      const response = claimed.has(ts)
        ? { ok: false, error: "already_reacted" }
        : { ok: true };
      claimed.add(ts);
      return Response.json(response);
    }
  }
  if (url.hostname === "api.github.com") {
    const expected =
      "/repos/MCPJam/inspector/actions/workflows/deploy-mcp-prod.yml/dispatches";
    if (url.pathname === expected && init?.method === "POST") {
      const body = JSON.parse(init.body);
      if (
        body.ref === "main" &&
        body.inputs.requested_by === "Release bot" &&
        Object.keys(body.inputs).length === 1
      )
        return new Response(null, { status: 204 });
    }
  }
  if (url.hostname === "127.0.0.1" || url.hostname === "localhost")
    return realFetch(input, init);
  throw new Error("Unexpected upstream request in the Soundcheck fixture");
};
