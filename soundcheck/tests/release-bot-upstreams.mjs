// Loaded only by the isolated next start process in the auth smoke test.
const realFetch = globalThis.fetch;
let claimed = false;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname === "slack.com") {
    if (url.pathname === "/api/reactions.get") {
      return Response.json({
        ok: true,
        channel: "fixture-channel",
        type: "message",
        message: {
          user: "fixture-operator",
          ts: url.searchParams.get("timestamp"),
          text: "The staged MCP build is the one we want in production now, <@fixture-bot>."
        }
      });
    }
    if (url.pathname === "/api/reactions.add") {
      const response = claimed
        ? { ok: false, error: "already_reacted" }
        : { ok: true };
      claimed = true;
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
