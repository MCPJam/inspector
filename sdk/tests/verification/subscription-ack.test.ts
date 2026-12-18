/**
 * `modern-subscription-ack-precedes-notifications` against the fixture table
 * Lean checked (`sdk/verification/Conformance/SubscriptionAck.lean`). The rule
 * is awaiting a ruling (SUB-A1): `expected` is the verdict under the reading
 * the SDK uses today, and `contested` marks what a ruling would change. Each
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
  ifStrict: Verdict,
});

const table = loadFixtureTable(
  "subscription-ack.json",
  z.object({
    ...tableHeader,
    awaitingRuling: z.object({
      id: z.string(),
      currentReading: z.string(),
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
  it("is the table for this check, awaiting ruling SUB-A1", () => {
    expect(table.check).toBe(ID);
    // The SDK's open ruling names the same readings the Lean model does.
    const ruling = conformanceRuling("SUB-A1");
    expect(ruling.checkId).toBe(ID);
    expect(table.awaitingRuling).toEqual({
      id: ruling.id,
      currentReading: ruling.currentReading,
      alternative: ruling.alternative,
    });
    expect(
      table.fixtures
        .filter((fixture) => fixture.contested)
        .map((fixture) => fixture.id)
    ).toEqual(["log-before-ack"]);
  });

  it.each(table.fixtures)(
    "$id: the SDK reaches the verdict Lean checked, unscored only if contested",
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
      // Exactly the answers a ruling would change are marked and unscored.
      expect(check?.awaitingRuling).toBe(
        fixture.contested ? "SUB-A1" : undefined
      );
      expect(result.profile?.pendingCheckIds.includes(ID)).toBe(
        fixture.contested
      );
    },
    15_000
  );
});
