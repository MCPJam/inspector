/**
 * S235 (`modern-missing-client-capabilities-rejected`): a request with no
 * `io.modelcontextprotocol/clientCapabilities` in `_meta` must be refused with
 * JSON-RPC `-32602`.
 *
 * 2026-07-28 basic/index.mdx, Per-request protocol fields: "A request missing
 * any required field is malformed; the server **MUST** reject it with JSON-RPC
 * error code `-32602` (Invalid params)."
 */

import { describe, expect, it } from "vitest";
import type { MCPCheckId } from "../../src/mcp-conformance/index.js";
import { MISSING_CLIENT_CAPABILITIES_PROBE_IDS } from "../../src/mcp-conformance/checks/missing-client-capabilities.js";
import {
  describeMissingMetaProbe,
  runAgainstFakeServer,
  verdict,
  type FakeServerOptions,
} from "./missing-meta-fake-server.js";

const ID: MCPCheckId = "modern-missing-client-capabilities-rejected";
const NAME = "io.modelcontextprotocol/clientCapabilities";

const run = async (options: FakeServerOptions = {}) => {
  const { check } = await runAgainstFakeServer(ID, options);
  if (!check) throw new Error(`${ID} missing from results`);
  return check;
};

describe("S235 missing client capabilities rejected", () => {
  it("P1: passes on -32602", async () => {
    const check = await run({ missing: "reject" });
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
    expect(check.details).toMatchObject({
      probedMethod: "tools/list",
      httpStatus: 400,
      jsonRpcCode: -32602,
    });
  });

  it("passes on -32602 with HTTP 200: the status is another check's rule", async () => {
    const check = await run({ missing: "status200" });
    expect(check.status).toBe("passed");
  });

  it("F1: fails when the server serves the request", async () => {
    const check = await run({ missing: "serve" });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toBe(
      `MCPJam sent tools/list with no ${NAME} in _meta. The server served it with a normal result (HTTP 200). A server must refuse a request that lacks a required _meta field with JSON-RPC error -32602 (Invalid params).`
    );
  });

  it("F2: fails on another code, -32600", async () => {
    const check = await run({ missing: "code32600" });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      "The server refused it with -32600."
    );
    expect(check.details).toMatchObject({ jsonRpcCode: -32600 });
  });

  it("fails on the header error code, -32020", async () => {
    const check = await run({ missing: "code32020" });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      "The server refused it with -32020."
    );
  });

  it("fails a bare 400: the server refused but sent no error code", async () => {
    const check = await run({ missing: "bare400" });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      "The server answered HTTP 400 with no JSON-RPC error."
    );
  });

  it("W1: could not run when the server answers 401", async () => {
    const check = await run({ status: 401 });
    expect(verdict(check)).toBe("could-not-run");
  });

  it("could not run when something in front of the server answers", async () => {
    const check = await run({ missing: "gateway502" });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("HTTP 502");
  });

  it("could not run when the refusal is cut off before its error code", async () => {
    const check = await run({ missing: "cutOff" });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("could not be read in full");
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
    const failed = await run({ noTools: true, missing: "serve" });
    expect(failed.status).toBe("failed");
    expect(failed.error?.message).toContain(
      `MCPJam sent server/discover with no ${NAME} in _meta.`
    );
  });
});

describe("S235 probe: the request it sends and the client rules it follows", () => {
  describeMissingMetaProbe({
    id: ID,
    omit: "clientCapabilities",
    probeIds: MISSING_CLIENT_CAPABILITIES_PROBE_IDS,
  });
});
