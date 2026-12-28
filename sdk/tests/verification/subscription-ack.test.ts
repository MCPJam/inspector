/**
 * `modern-subscription-ack-precedes-notifications` against the fixture table
 * Lean checked (`sdk/verification/Conformance/SubscriptionAck.lean`).
 * `expected` is the verdict under ruling SUB-A1 (18 Dec: strict), and
 * `contested` marks the fixture the two readings grade differently. Each
 * fixture names a handler from `tests/support/subscription-fixture.ts`, served
 * on a real port so the listen stream behaves as it would on the wire.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";
import { toNodeHandler } from "@modelcontextprotocol/node";
import type { McpHttpHandler } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { conformanceRuling } from "../../src/conformance-rulings.js";
import { MCPConformanceTest } from "../../src/mcp-conformance/index.js";
import { verdict } from "../mcp-conformance/missing-meta-fake-server.js";
import {
  createMisbehavingSubscriptionHandler,
  createSubscriptionFixtureHandler,
} from "../support/subscription-fixture.js";
import { loadFixtureTable, tableHeader, Verdict } from "./lean-table.js";

const ID = "modern-subscription-ack-precedes-notifications";

const Mode = z.enum([
  "default",
  "nothing-subscribable",
  "notification-before-ack",
  "no-ack",
  "silent",
  "log-no-ack",
  "log-on-stream",
  "log-before-ack",
  "error-status-stream",
]);

const Fixture = z.object({
  id: z.string(),
  protocolVersion: z.enum([
    "2025-03-26",
    "2025-06-18",
    "2025-11-25",
    "2026-07-28",
  ]),
  mode: Mode,
  expected: Verdict,
  contested: z.boolean(),
  ifChangesOnly: Verdict,
});

const table = loadFixtureTable(
  "subscription-ack.json",
  z.object({
    ...tableHeader,
    ruling: z.object({
      id: z.string(),
      decidedOn: z.string(),
      reading: z.string(),
      alternative: z.string(),
    }),
    fixtures: z.array(Fixture).min(1),
  })
);

function handlerFor(mode: z.infer<typeof Mode>): McpHttpHandler {
  switch (mode) {
    case "default":
      return createSubscriptionFixtureHandler();
    case "nothing-subscribable":
      return createSubscriptionFixtureHandler({
        capabilities: {
          toolsListChanged: false,
          promptsListChanged: false,
          resourcesListChanged: false,
          resourcesSubscribe: false,
        },
      });
    default:
      return createMisbehavingSubscriptionHandler(mode);
  }
}

const closers: Array<() => Promise<void>> = [];

async function serve(handler: McpHttpHandler): Promise<string> {
  const server = http.createServer(toNodeHandler(handler));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port =
    typeof address === "object" && address ? (address as AddressInfo).port : 0;
  closers.push(async () => {
    await handler.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return `http://127.0.0.1:${port}/mcp`;
}

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

describe("modern-subscription-ack-precedes-notifications replays the Lean-checked table", () => {
  it("is the table for this check, graded by ruling SUB-A1 (strict)", () => {
    expect(table.check).toBe(ID);
    // The SDK records the same decision the Lean model grades by.
    const ruling = conformanceRuling("SUB-A1");
    expect(ruling.checkId).toBe(ID);
    expect(table.ruling).toEqual({
      id: ruling.id,
      decidedOn: ruling.decision?.decidedOn,
      reading: ruling.decision?.reading,
      alternative: ruling.currentReading,
    });
    expect(
      table.fixtures
        .filter((fixture) => fixture.contested)
        .map((fixture) => fixture.id)
    ).toEqual(["log-without-ack", "log-before-ack"]);
  });

  it.each(table.fixtures)(
    "$id: the SDK reaches the verdict Lean checked, and scores it",
    async (fixture) => {
      const serverUrl = await serve(handlerFor(fixture.mode));
      const result = await new MCPConformanceTest({
        serverUrl,
        protocolVersion: fixture.protocolVersion,
        checkIds: [ID],
        readinessIds: [],
        // The check watches the stream for at most 2 s, so 3 s is enough and
        // keeps a silent stream's wait inside the test timeout.
        checkTimeout: 3_000,
      }).run();
      const check = result.checks.find((entry) => entry.id === ID);
      expect(verdict(check)).toBe(fixture.expected);
      // The ruling is made, so no answer awaits it and every one is scored.
      expect(check?.awaitingRuling).toBeUndefined();
      expect(result.profile?.pendingCheckIds).not.toContain(ID);
    },
    15_000
  );
});
