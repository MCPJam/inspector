import { test } from "node:test";
import assert from "node:assert/strict";
import {
  changesetBump,
  checkPythonRelease,
  handWrittenPython,
  protocolChange,
  pythonReleasesActive,
} from "./python-release-checks.mjs";

const method = (properties, required = [], $defs = {}) => ({
  params: { type: "object", properties, required, additionalProperties: false, $defs },
  result: {},
});
const schema = (methods) => ({ methods, constants: {} });
const base = schema({
  "EvalTest.run": method(
    { self: { $ref: "#/$defs/HandleRef" }, options: { $ref: "#/$defs/Options" } },
    ["self"],
    {
      HandleRef: { type: "object", properties: { $handle: { type: "string" } }, required: ["$handle"] },
      Options: { type: "object", properties: { iterations: { type: "integer" }, mode: { enum: ["a", "b"] } } },
    }
  ),
});
const edit = (fn) => {
  const copy = structuredClone(base);
  fn(copy.methods["EvalTest.run"].params);
  return copy;
};

test("a removed or renamed field, a new required field and a narrowed enum are breaking", () => {
  const cases = [
    edit((p) => delete p.$defs.Options.properties.iterations),
    edit((p) => (p.$defs.Options.properties.count = p.$defs.Options.properties.iterations) && delete p.$defs.Options.properties.iterations),
    edit((p) => (p.$defs.Options.required = ["iterations"])),
    edit((p) => (p.$defs.Options.properties.mode.enum = ["a"])),
    edit((p) => (p.$defs.Options.properties.iterations.type = "string")),
    schema({}),
  ];
  for (const head of cases) assert.equal(protocolChange(base, head).level, "major", JSON.stringify(head));
});

test("a new method, an optional field or a wider enum is an addition", () => {
  const cases = [
    { ...base, methods: { ...base.methods, "EvalTest.accuracy": method({ self: {} }, ["self"]) } },
    edit((p) => (p.$defs.Options.properties.timeout = { type: "number" })),
    edit((p) => p.$defs.Options.properties.mode.enum.push("c")),
  ];
  for (const head of cases) assert.equal(protocolChange(base, head).level, "minor");
  assert.equal(protocolChange(base, structuredClone(base)).level, "none");
});

test("reads the highest @mcpjam/python bump from changeset front matter", () => {
  const sdkOnly = '---\n"@mcpjam/sdk": minor\n---\n\nAdds a thing.\n';
  const patch = '---\n"@mcpjam/python": patch\n"@mcpjam/sdk": major\n---\n\nFix.\n';
  const minor = "---\n'@mcpjam/python': minor\n---\n\nNew API.\n";
  assert.equal(changesetBump([]), "none");
  assert.equal(changesetBump([sdkOnly]), "none");
  assert.equal(changesetBump([sdkOnly, patch]), "patch");
  assert.equal(changesetBump([patch, minor]), "minor");
});

test("only hand-written files under python/src count", () => {
  assert.deepEqual(
    handWrittenPython([
      "python/src/mcpjam/_api.py",
      "python/src/mcpjam/_generated/protocol.py",
      "python/tests/test_evals.py",
      "sdk/src/index.ts",
    ]),
    ["python/src/mcpjam/_api.py"]
  );
});

test("names the changeset a breaking protocol change needs, and passes with it", () => {
  const protocol = protocolChange(base, edit((p) => delete p.$defs.Options.properties.iterations));
  const missing = checkPythonRelease({ active: true, protocol, handWritten: [], bump: "minor" });
  assert.equal(missing.ok, false);
  assert.match(missing.message, /needs an @mcpjam\/python major changeset \(it has a minor\)/);
  assert.match(missing.message, /field iterations was removed/);
  assert.equal(checkPythonRelease({ active: true, protocol, handWritten: [], bump: "major" }).ok, true);
});

test("hand-written changes need a patch; nothing is needed while Python is ignored", () => {
  const protocol = { level: "none", reasons: [] };
  const handWritten = ["python/src/mcpjam/_api.py"];
  assert.match(checkPythonRelease({ active: true, protocol, handWritten, bump: "none" }).message, /patch changeset/);
  assert.equal(checkPythonRelease({ active: true, protocol, handWritten, bump: "patch" }).ok, true);
  assert.equal(pythonReleasesActive({ ignore: ["@mcpjam/python"] }), false);
  assert.equal(checkPythonRelease({ active: false, protocol: { level: "major", reasons: [] }, handWritten, bump: "none" }).ok, true);
});

test("a field added inside a union variant is an addition; a dropped variant breaks", () => {
  const union = (variants) => schema({ "M.connect": method({ config: { anyOf: variants } }, ["config"]) });
  const stdio = { type: "object", properties: { command: { type: "string" } }, required: ["command"] };
  const http = { type: "object", properties: { url: { type: "string" } }, required: ["url"] };
  const httpPlus = { ...http, properties: { ...http.properties, timeout: { type: "number" } } };
  assert.equal(protocolChange(union([stdio, http]), union([stdio, httpPlus])).level, "minor");
  assert.equal(protocolChange(union([stdio, http]), union([http])).level, "major");
  assert.equal(protocolChange(union([http]), union([stdio, http])).level, "minor");
});

test("a renamed discriminator const in a union variant is breaking", () => {
  const descriptor = (kind) => ({
    type: "object",
    properties: { kind: { type: "string", const: kind }, options: { type: "object" } },
    required: ["kind"],
  });
  const assertion = { type: "object", properties: { kind: { type: "string", const: "assertion" } }, required: ["kind"] };
  const union = (kind) => schema({ "EvalTest.new": method({ evaluator: { anyOf: [assertion, descriptor(kind)] } }) });
  const change = protocolChange(union("judge"), union("llm-judge"));
  assert.equal(change.level, "major");
  assert.ok(change.reasons.some((r) => /values lost judge/.test(r.text)), JSON.stringify(change.reasons));
});

test("a changed record value type is breaking", () => {
  const record = (type) =>
    schema({ "Suite.toEvalResults": method({ caseIdByTest: { type: "object", additionalProperties: { type } } }) });
  assert.equal(protocolChange(record("string"), record("number")).level, "major");
  assert.equal(protocolChange(record("string"), record("string")).level, "none");
});

test("an enum added to a free string param narrows it", () => {
  const param = (mode) => schema({ "M.run": method({ mode }) });
  assert.equal(protocolChange(param({ type: "string" }), param({ type: "string", enum: ["fast", "slow"] })).level, "major");
  assert.equal(protocolChange(param({}), param({ type: "string" })).level, "major");
  assert.equal(protocolChange(param({ type: "string", enum: ["fast"] }), param({ type: "string" })).level, "minor");
});

test("integer to number widens params harmlessly but breaks a result's readers", () => {
  const withResult = (type) => ({
    methods: { "EvalTest.run": { params: { type: "object", properties: { n: { type } } }, result: { type: "object", properties: { n: { type } }, required: ["n"] } } },
    constants: {},
  });
  const paramsOnly = (type) => schema({ "M.run": method({ n: { type } }) });
  assert.equal(protocolChange(paramsOnly("integer"), paramsOnly("number")).level, "none");
  const change = protocolChange(withResult("integer"), withResult("number"));
  assert.equal(change.level, "major");
  assert.ok(change.reasons.some((r) => /result.*type now also allows number/.test(r.text)), JSON.stringify(change.reasons));
});

test("the callback envelope is compared too", () => {
  const envelope = (properties, required) => ({
    ...schema({}),
    callbacks: { "callback.invoke": { type: "object", properties, required, additionalProperties: false } },
  });
  const base = envelope({ callbackId: { type: "string" }, args: { type: "array" } }, ["callbackId", "args"]);
  assert.equal(protocolChange(base, structuredClone(base)).level, "none");
  assert.equal(protocolChange(base, envelope({ callbackId: { type: "string" } }, ["callbackId"])).level, "major");
  assert.equal(protocolChange(base, envelope({ callbackId: { type: "number" }, args: { type: "array" } }, ["callbackId", "args"])).level, "major");
  assert.equal(protocolChange(base, { ...schema({}), callbacks: {} }).level, "major");
});

test("an open record that becomes a strict object narrows params; closing a result is safe", () => {
  const open = { type: "object", additionalProperties: {} };
  const strict = {
    type: "object",
    properties: { caseId: { type: "string" }, passed: { type: "boolean" } },
    additionalProperties: false,
  };
  const params = (options) => schema({ "PromptResult.toEvalResult": method({ options }) });
  const change = protocolChange(params(open), params(strict));
  assert.equal(change.level, "major");
  assert.ok(change.reasons.some((r) => /no longer takes keys beyond its fields/.test(r.text)), JSON.stringify(change.reasons));
  // Reopening it, fields kept, accepts everything it did.
  assert.equal(protocolChange(params(strict), params({ ...strict, additionalProperties: {} })).level, "minor");
  // For a result, closing it is the safe direction.
  const result = (shape) => ({ methods: { "M.read": { params: { type: "object" }, result: shape } }, constants: {} });
  assert.equal(protocolChange(result(open), result(strict)).level, "minor");
  assert.equal(protocolChange(result(strict), result(open)).level, "major");
});
