import { afterEach, describe, expect, it } from "vitest";
import { MCPConformanceTest } from "../../src/mcp-conformance/index.js";
import {
  serveWireFixture,
  type WireFixtureOptions,
} from "../support/wire-schema-fixture.js";

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

/**
 * End-to-end replay of the sweep's findings: the check has to fire against a
 * real server over a real socket, not just against hand-built observations.
 * The `checkIds` selection keeps each run to `server/discover` + `tools/list`
 * traffic so the assertion is about the schema pass and nothing else.
 */
async function runAgainst(options: WireFixtureOptions) {
  const fixture = await serveWireFixture(options);
  closers.push(fixture.close);
  const result = await new MCPConformanceTest({
    serverUrl: fixture.url,
    protocolVersion: "2026-07-28",
    checkTimeout: 5_000,
    checkIds: ["modern-server-discover", "wire-schema-valid"],
  }).run();
  const check = result.checks.find((entry) => entry.id === "wire-schema-valid");
  if (!check) throw new Error("wire-schema-valid did not appear in the run");
  return { result, check };
}

// Each case stands up an HTTP fixture and drives a full conformance run
// through it. Vitest's 5s default is under the wire on a loaded CI box, and a
// timeout here reads as a product hang rather than an impatient runner.
describe(
  "wire-schema-valid against production-shaped defects",
  { timeout: 20_000 },
  () => {
    it("passes a conforming server (the linear/notion shape)", async () => {
      const { check } = await runAgainst({});
      expect([check.id, check.status, check.error?.message]).toEqual([
        "wire-schema-valid",
        "passed",
        undefined,
      ]);
      expect(check.details?.violationCount).toBe(0);
      // Non-vacuity: it graded real traffic, and graded some of it against a
      // METHOD-SPECIFIC definition rather than the near-empty envelope union.
      expect(Number(check.details?.messagesValidated)).toBeGreaterThan(0);
      expect(Number(check.details?.methodCorrelated)).toBeGreaterThan(0);
    });

    // The 2026-08-26 sweep's most-reported finding: `wire-schema-valid` failed on
    // ALL twelve hosted servers at BOTH revisions, and on five of them it was the
    // only failed check on an otherwise clean run. Every one of those failures
    // was the server's own OAuth metadata being graded as a JSON-RPC message.
    it("ignores OAuth metadata documents, which are not JSON-RPC", async () => {
      const { check } = await runAgainst({ serveOAuthMetadata: true });

      expect([check.id, check.status, check.error?.message]).toEqual([
        "wire-schema-valid",
        "passed",
        undefined,
      ]);
      expect(check.details?.violationCount).toBe(0);
      // The exact reported symptom, pinned so a regression names itself rather
      // than showing up as an opaque count.
      expect(String(check.error?.message ?? "")).not.toMatch(
        /oauth-protected-resource|must have required property 'jsonrpc'/
      );
      // Non-vacuity: the run still graded real JSON-RPC traffic. Without this a
      // recorder that dropped EVERYTHING would satisfy the assertions above.
      expect(Number(check.details?.messagesValidated)).toBeGreaterThan(0);
      expect(Number(check.details?.methodCorrelated)).toBeGreaterThan(0);
    });

    it("fails list results missing ttlMs and cacheScope (the hubspot shape)", async () => {
      const { check } = await runAgainst({ omitCacheHints: true });
      expect(check.status).toBe("failed");
      expect(check.error?.message).toContain("ttlMs");
      expect(check.error?.message).toContain("cacheScope");
    });

    // Catalog 44.W3. An answer whose id matches no request cannot be tied to
    // its method, so it is checked only against the near-vacuous envelope
    // union. With nothing else wrong, the check has not graded that answer as
    // its description claims: could not run, naming the answer.
    it("could not run when a result cannot be matched to its request", async () => {
      const { check } = await runAgainst({ wrongIdFor: "server/discover" });
      expect(check).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
      });
      expect(check.error?.message).toMatch(/could not be matched/);
      // Every server/discover answer, and nothing else.
      const unmatched = check.details?.unmatchedResults as Array<{
        origin: string;
        id: unknown;
      }>;
      expect(unmatched.length).toBeGreaterThan(0);
      for (const entry of unmatched) {
        expect(entry).toMatchObject({
          origin: "POST server/discover",
          id: expect.stringMatching(/^not-/),
        });
      }
    });

    it("still fails a violation when another result was unmatched, and lists it", async () => {
      const { check } = await runAgainst({
        wrongIdFor: "server/discover",
        omitResultType: true,
      });
      expect(check.status).toBe("failed");
      // The unmatched results are in the failed details too, so a reader sees
      // that some answers were not graded against their method.
      expect(check.details?.unmatchedResults).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ origin: "POST server/discover" }),
        ])
      );
    });

    it("fails results missing resultType", async () => {
      const { check } = await runAgainst({ omitResultType: true });
      expect(check.status).toBe("failed");
      expect(check.error?.message).toContain("resultType");
    });

    it('fails envelopes carrying "id": null (the canva shape)', async () => {
      const { check } = await runAgainst({ nullEnvelopeId: true });
      expect(check.status).toBe("failed");
      expect(check.error?.message).toContain("/id");
    });

    it("fails the verdict now that the profile scores it", async () => {
      // Pending until v2026-11-01.1, so a violation could not fail a server
      // that was green before the check existed. Promotion is what makes it
      // count.
      const { result } = await runAgainst({ omitCacheHints: true });
      expect(result.profile?.pendingCheckIds).not.toContain(
        "wire-schema-valid"
      );
      expect(result.outcome).toBe("failed");
    });

    it("stamps the schema digest onto the run's profile", async () => {
      const { result } = await runAgainst({});
      expect(result.profile?.schemaDigest).toMatch(/^[0-9a-f]{64}$/);
    });
  }
);
