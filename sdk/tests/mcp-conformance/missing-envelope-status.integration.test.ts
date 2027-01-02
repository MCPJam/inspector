/**
 * S232 (`modern-missing-envelope-status-400`): a request that lacks a
 * required `_meta` field must be refused with HTTP 400.
 *
 * 2026-07-28 basic/index.mdx, Per-request protocol fields: "A request missing
 * any required field is malformed; the server **MUST** reject it with JSON-RPC
 * error code `-32602` (Invalid params). On HTTP, the response status **MUST**
 * be `400 Bad Request`."
 */

import { describe, expect, it } from "vitest";
import type { MCPCheckId } from "../../src/mcp-conformance/index.js";
import { MISSING_ENVELOPE_STATUS_PROBE_IDS } from "../../src/mcp-conformance/checks/missing-envelope-status.js";
import {
  describeMissingMetaProbe,
  runAgainstFakeServer,
  verdict,
  type FakeServerOptions,
} from "./missing-meta-fake-server.js";

const ID: MCPCheckId = "modern-missing-envelope-status-400";
const NAME = "io.modelcontextprotocol/clientCapabilities";
const RULE =
  "A server must refuse a request that lacks a required _meta field with HTTP 400 Bad Request.";

const run = async (options: FakeServerOptions = {}) => {
  const { check } = await runAgainstFakeServer(ID, options);
  if (!check) throw new Error(`${ID} missing from results`);
  return check;
};

describe("S232 missing _meta fields get HTTP 400", () => {
  it("P1: passes on HTTP 400", async () => {
    const check = await run({ missing: "reject" });
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
    expect(check.details).toMatchObject({
      probedMethod: "tools/list",
      httpStatus: 400,
      jsonRpcCode: -32602,
    });
  });

  it("passes on HTTP 400 with another code: the code is another check's rule", async () => {
    expect((await run({ missing: "code32600" })).status).toBe("passed");
  });

  it("passes a bare 400: the status is the one the rule names", async () => {
    expect((await run({ missing: "bare400" })).status).toBe("passed");
  });

  it("F1: fails on -32602 with HTTP 200", async () => {
    const check = await run({ missing: "status200" });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toBe(
      `MCPJam sent tools/list with no ${NAME} in _meta. The server refused it with -32602 but HTTP 200. ${RULE}`
    );
    expect(check.details).toMatchObject({
      httpStatus: 200,
      jsonRpcCode: -32602,
    });
  });

  it("F2: fails when the server serves the request", async () => {
    const check = await run({ missing: "serve" });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toBe(
      `MCPJam sent tools/list with no ${NAME} in _meta. The server served it with a normal result (HTTP 200). ${RULE}`
    );
  });

  it("W1: could not run when the server answers 401", async () => {
    expect(verdict(await run({ status: 401 }))).toBe("could-not-run");
  });

  it("could not run when something in front of the server answers", async () => {
    const check = await run({ missing: "gateway502" });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("HTTP 502");
  });

  it("passes a 400 whose body is cut off: the status was read", async () => {
    expect((await run({ missing: "cutOff" })).status).toBe("passed");
  });

  it("could not run when the server does not answer in time", async () => {
    expect(verdict(await run({ missing: "hang" }))).toBe("could-not-run");
  });

  it("could not run when the server cannot be reached", async () => {
    const check = await run({ missing: "unreachable" });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("could not be reached");
  });

  it("grades the server/discover answer when the server has no tools/list", async () => {
    const passed = await run({ noTools: true, missing: "reject" });
    expect(passed.status).toBe("passed");
    expect(passed.details).toMatchObject({ probedMethod: "server/discover" });
    const failed = await run({ noTools: true, missing: "status200" });
    expect(failed.status).toBe("failed");
    expect(failed.error?.message).toContain(
      `MCPJam sent server/discover with no ${NAME} in _meta.`
    );
  });
});

describe("S232 probe: the request it sends and the client rules it follows", () => {
  describeMissingMetaProbe({
    id: ID,
    omit: "clientCapabilities",
    probeIds: MISSING_ENVELOPE_STATUS_PROBE_IDS,
  });
});
