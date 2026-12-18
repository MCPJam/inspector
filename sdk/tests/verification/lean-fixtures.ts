/**
 * The adapter between a fixture table that Lean checked
 * (`sdk/verification/fixtures/*.json`, written by `lake exe export-fixtures`)
 * and the SDK. It only translates: a fixture into the fake server's options,
 * and a run into the evidence the table records. It never grades, so a
 * disagreement can only come from the SDK or from the table.
 */

import { readFileSync } from "node:fs";
import { z } from "zod";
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
  expected: z.enum(["passed", "failed", "could-not-run", "not-applicable"]),
  probes: z.number().int().nonnegative(),
  probedMethod: z.string().nullable(),
  httpStatus: z.number().int().nullable(),
  jsonRpcCode: z.number().int().nullable(),
});

const FixtureTable = z.object({
  generatedBy: z.string(),
  check: z.string(),
  rule: z.object({
    repo: z.string(),
    commit: z.string(),
    path: z.string(),
    lines: z.string(),
    excerptSha256: z.string(),
  }),
  probe: ProbeShape,
  fixtures: z.array(Fixture).min(1),
});

export type LeanFixture = z.infer<typeof Fixture>;
export type LeanProbeShape = z.infer<typeof ProbeShape>;

/** Read and validate a table from `sdk/verification/fixtures/`. */
export function loadFixtureTable(file: string): z.infer<typeof FixtureTable> {
  const url = new URL(`../../verification/fixtures/${file}`, import.meta.url);
  return FixtureTable.parse(JSON.parse(readFileSync(url, "utf8")));
}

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
