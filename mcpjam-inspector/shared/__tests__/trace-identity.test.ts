import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  deriveSpanId,
  deriveTraceId,
  turnTraceKey,
  type TraceIdSeed,
} from "../trace-identity";

// The backend's exporter derives every exported id with the same module; the
// backend pins both this copy and these vectors (`convex/lib/mirrors.json`).
const __dirname = dirname(fileURLToPath(import.meta.url));
const { vectors } = JSON.parse(
  readFileSync(
    join(__dirname, "fixtures/trace-identity-parity-fixtures.json"),
    "utf8",
  ),
) as {
  vectors: Array<{
    name: string;
    chatSessionId: string;
    seed: TraceIdSeed;
    traceSeed: string;
    traceId: string;
    spans: Array<{ localSpanId: string; spanSeed: string; spanId: string }>;
  }>;
};

describe("trace-identity copy", () => {
  it("covers both schemes", () => {
    const schemes = new Set(vectors.map((v) => v.seed.scheme));
    expect([...schemes].sort()).toEqual(["position", "turn"]);
  });

  it.each(vectors.map((v) => [v.name, v] as const))(
    "reproduces %s",
    async (_name, vector) => {
      expect(`${vector.chatSessionId}:trace:${turnTraceKey(vector.seed)}`).toBe(
        vector.traceSeed,
      );
      expect(await deriveTraceId(vector.chatSessionId, vector.seed)).toBe(
        vector.traceId,
      );
      for (const span of vector.spans) {
        expect(
          await deriveSpanId(
            vector.chatSessionId,
            vector.seed,
            span.localSpanId,
          ),
        ).toBe(span.spanId);
      }
    },
  );
});
