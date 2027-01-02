import assert from "node:assert/strict";
import * as factory from "@mcpjam/sdk/model-factory";
import * as neutral from "../dist/model-factory.js";

const isNode = process.argv[2] === "node";
assert.deepEqual(Object.keys(factory), Object.keys(neutral));

process.env.DO_NOT_TRACK = "1";
const requests = [];
globalThis.fetch = async (input, init) => {
  requests.push(new Request(input, init));
  return Response.json(
    { code: "FORBIDDEN", error: "fixture" },
    { status: 403 }
  );
};
const model = factory.createModelFromString(
  "mcpjam/anthropic/claude-haiku-4.5",
  {
    apiKey: "fixture",
    mcpjamProject: "demo",
    mcpjamBaseUrl: "https://app.mcpjam.com",
  }
);
await assert.rejects(
  model.doGenerate({
    prompt: [{ role: "user", content: [{ type: "text", text: "fixture" }] }],
  }),
  { status: 403, code: "FORBIDDEN" }
);
assert.equal(requests.length, 1);
assert.equal(
  requests[0].url,
  "https://app.mcpjam.com/api/v1/projects/demo/model-leases"
);
assert.equal(requests[0].redirect, "error");
assert.equal(requests[0].headers.get("dnt"), isNode ? "1" : null);
assert.equal(factory === neutral, !isNode);
