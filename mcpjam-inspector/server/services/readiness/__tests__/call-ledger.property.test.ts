import {
  DIRECTORY_TEST_CALL_OUTCOMES,
  DIRECTORY_TEST_CALL_PHASES,
} from "@mcpjam/sdk";
import { checkProperty } from "@mcpjam/testing/property";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  readRunCallLedger,
  recordRunCall,
  toCallRecord,
  type LedgerCallWrite,
} from "../call-ledger.js";
import { ReadinessLeaseLostError } from "../runner.js";

const LEASE = { runId: "run_1", jobId: "job_1" };
const ROW = {
  callKey: "create#valid",
  tool: "create",
  phase: "started",
  inputDigest: "digest-1",
  ranBy: { kind: "direct-call" },
} as const;
const WRITE: LedgerCallWrite = { ...ROW, effect: "write" };

beforeEach(() => {
  vi.stubEnv("CONVEX_HTTP_URL", "https://backend.test");
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "service-token");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("reads a row whole or not at all, and drops only what it may", async () => {
  const report = await checkProperty(
    (draw) => {
      const row: Record<string, unknown> = {
        ...ROW,
        phase: draw.pick(DIRECTORY_TEST_CALL_PHASES),
        ranBy: draw.pick([
          { kind: "direct-call" },
          { kind: "eval-run", client: "claude" },
          { kind: "directory", directory: "openai" },
        ]),
        outcome: draw.pick([undefined, ...DIRECTORY_TEST_CALL_OUTCOMES]),
        captured: draw.pick([
          undefined,
          [],
          [
            { fixture: "__proto__", name: "id", value: 7 },
            { fixture: "__proto__", name: "slug", value: "seven" },
            { fixture: "record", name: "id", value: "r-1" },
          ],
        ]),
        detail: draw.pick([undefined, "Not found"]),
        startedAt: draw.pick([undefined, 0, 1_000]),
        account: draw.pick([undefined, "account-1"]),
        endpoint: draw.pick([undefined, "https://server.test/mcp"]),
        effect: "write",
        attempts: 1,
      };
      const broken = draw.pick([undefined, ...Object.keys(ROW)]);
      if (broken)
        row[broken] = draw.pick([
          undefined,
          null,
          7,
          "sent",
          {},
          { kind: "someone" },
        ]);
      const planRevision = draw.pick([undefined, 0, 3]);
      const record = toCallRecord(row, planRevision);
      draw.note(JSON.stringify(row));
      draw.note(JSON.stringify(record));

      // "sent" is a name some fields may hold, and no phase or client.
      const named =
        row[broken ?? ""] === "sent" &&
        broken !== "phase" &&
        broken !== "ranBy";
      if (broken && !named)
        return record !== undefined && "refuses a row it cannot read";
      if (!record) return "reads a row it knows";
      draw.saw("read");
      if ("effect" in record || "attempts" in record)
        return "keeps only the record's fields";
      if (record.planRevision !== planRevision)
        return "carries the plan it ran under";
      for (const key of [
        ...Object.keys(ROW),
        "outcome",
        "detail",
        "startedAt",
        "account",
        "endpoint",
      ] as const) {
        const kept = record[key as keyof typeof record];
        if (JSON.stringify(kept) !== JSON.stringify(row[key]))
          return `keeps ${key}`;
      }
      const kept = Object.entries(record.captured ?? {}).flatMap(
        ([fixture, values]) =>
          Object.entries(values).map(([name, value]) => ({
            fixture,
            name,
            value,
          })),
      );
      if (JSON.stringify(kept) !== JSON.stringify(row.captured ?? [])) {
        return "keeps each captured value under its fixture";
      }
    },
    { runs: 5_000, seed: 1 },
  );
  expect(report.saw.read).toBeGreaterThan(1_000);
});

it("stops a run only when its lease is gone, and never takes a doubtful answer", async () => {
  await checkProperty(
    async (draw) => {
      const status = draw.pick([200, 400, 404, 409, 500]);
      const error = draw.pick([
        undefined,
        "lease_lost",
        "not_found",
        "call_in_doubt",
      ]);
      const stored = draw.pick([undefined, ROW, { ...ROW, phase: "sent" }]);
      const reads = draw.pick([true, false]);
      const body = {
        error,
        ...(reads
          ? { calls: stored ? [stored] : undefined }
          : { call: stored }),
      };
      vi.stubGlobal("fetch", async () => Response.json(body, { status }));
      const answer = await (
        reads ? readRunCallLedger(LEASE) : recordRunCall(LEASE, WRITE)
      ).catch((caught: Error) => caught);
      draw.note(
        `${reads ? "read" : "write"} ${status} ${JSON.stringify(body)}`,
      );
      draw.note(
        answer instanceof Error
          ? `${answer.name}: ${answer.message}`
          : JSON.stringify(answer),
      );

      const gone =
        (status === 409 && error === "lease_lost") ||
        (status === 404 && error === "not_found");
      if (answer instanceof ReadinessLeaseLostError !== gone)
        return "stops when the lease is gone";
      if (gone) return;
      const good = status === 200 && stored === ROW;
      const refusal =
        !reads && (status === 409 || status === 400) && error !== undefined;
      if (answer instanceof Error)
        return (good || refusal) && "takes a clear answer";
      if (!good && !refusal) return "takes only a clear answer";
      if (
        "kind" in answer &&
        answer.kind !== (refusal ? "refused" : "recorded")
      ) {
        return "says whether the call was recorded";
      }
    },
    { everyCase: true, maxCases: 200 },
  );
});
