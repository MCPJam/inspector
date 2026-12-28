/**
 * The adapter between S237's Lean-checked fixture table
 * (`sdk/verification/fixtures/s237.json`) and the SDK. It only translates: a
 * fixture into the fake server's options, and a run into the evidence the
 * table records. It never grades, so a disagreement can only come from the
 * SDK or from the table.
 */

import { z } from "zod";
import { loadFixtureTable, tableHeader, Verdict } from "./lean-table.js";
import type { MCPCheckResult } from "../../src/mcp-conformance/index.js";
import {
  CLIENT_CAPABILITIES_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "../../src/mcp-conformance/raw-http.js";
import {
  verdict,
  type FakeServerOptions,
  type MissingAnswer,
  type SentRequest,
} from "../mcp-conformance/missing-meta-fake-server.js";

const MISSING_ANSWERS = [
  "reject",
  "status200",
  "code32600",
  "code32020",
  "serve",
  "bare400",
  "gateway502",
  "hang",
  "unreachable",
  "cutOff",
] as const satisfies readonly MissingAnswer[];

const ProbeShape = z.object({
  method: z.string(),
  headerVersion: z.string().nullable(),
  bodyVersion: z.string().nullable(),
  bodyCapabilities: z.boolean(),
});

const Fixture = z.object({
  id: z.string(),
  server: z.object({
    missing: z.enum(MISSING_ANSWERS),
    loginWall: z.boolean(),
    noTools: z.boolean(),
    protocolVersion: z.string(),
  }),
  expected: Verdict,
  probes: z.number().int().nonnegative(),
  probedMethod: z.string().nullable(),
  httpStatus: z.number().int().nullable(),
  jsonRpcCode: z.number().int().nullable(),
});

const S237Table = z.object({
  ...tableHeader,
  probe: ProbeShape,
  fixtures: z.array(Fixture).min(1),
});

export type LeanFixture = z.infer<typeof Fixture>;
export type LeanProbeShape = z.infer<typeof ProbeShape>;

/** S237's table, validated. */
export const loadS237Table = () => loadFixtureTable("s237.json", S237Table);

/** The fake server's options for one fixture. */
export function toFakeServerOptions(fixture: LeanFixture): FakeServerOptions {
  return {
    missing: fixture.server.missing,
    noTools: fixture.server.noTools,
    protocolVersion: fixture.server.protocolVersion,
    ...(fixture.server.loginWall ? { status: 401 } : {}),
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const bodyOf = (request: SentRequest): Record<string, unknown> => {
  const body: unknown = JSON.parse(request.rawBody || "{}");
  return isRecord(body) ? body : {};
};

/** A sent probe in the terms of the Lean model's `Probe`. */
export function probeShape(request: SentRequest): LeanProbeShape {
  const body = bodyOf(request);
  const params = isRecord(body.params) ? body.params : {};
  const meta = isRecord(params._meta) ? params._meta : {};
  const bodyVersion = meta[PROTOCOL_VERSION_META_KEY];
  return {
    method: typeof body.method === "string" ? body.method : "",
    headerVersion: request.headers["mcp-protocol-version"] ?? null,
    bodyVersion: typeof bodyVersion === "string" ? bodyVersion : null,
    bodyCapabilities: isRecord(meta[CLIENT_CAPABILITIES_META_KEY]),
  };
}

/** The fields of a fixture that a run produces, read from that run. */
export interface RunEvidence {
  verdict: string | undefined;
  probes: number;
  probedMethod: string | null;
  httpStatus: number | null;
  jsonRpcCode: number | null;
}

export const evidenceOf = (fixture: LeanFixture): RunEvidence => ({
  verdict: fixture.expected,
  probes: fixture.probes,
  probedMethod: fixture.probedMethod,
  httpStatus: fixture.httpStatus,
  jsonRpcCode: fixture.jsonRpcCode,
});

/** What one run showed. `probes` are the check's own requests, in order. */
export function runEvidence(
  check: MCPCheckResult | undefined,
  probes: SentRequest[]
): RunEvidence {
  const details = check?.details ?? {};
  const last = probes.at(-1);
  return {
    verdict: verdict(check),
    probes: probes.length,
    probedMethod: last ? probeShape(last).method : null,
    httpStatus:
      typeof details.httpStatus === "number" ? details.httpStatus : null,
    jsonRpcCode:
      typeof details.jsonRpcCode === "number" ? details.jsonRpcCode : null,
  };
}
