import { checkProperty } from "@mcpjam/testing/property";
import { canonicalJson } from "../src/contract/canonical";
import {
  errorScoreResult,
  finalizeScoreResult,
  resolveScoreDefinition,
} from "../src/contract/derive";
import {
  MAX_ERROR_LENGTH,
  MAX_EVIDENCE_ENTRIES,
  MAX_EVIDENCE_ENTRY_LENGTH,
  MAX_RATIONALE_LENGTH,
} from "../src/contract/types";

const THRESHOLDS = [0, 0.5, 0.7, 1];
const JUDGE = {
  scorerId: "judge",
  idSource: "explicit",
  scorerVersion: "1",
  implementationHash: "hash",
  deterministic: false,
  passThreshold: 1,
  role: "gating",
} as const;

describe("finalizeScoreResult", () => {
  const definition = (passThreshold: number) =>
    resolveScoreDefinition({ ...JUDGE, passThreshold, model: "default-model" });

  it("scores a number from 0 to 1 against the threshold, and calls anything else an error", async () => {
    const report = await checkProperty(
      (draw) => {
        const value: number = draw.pick([
          0,
          0.5,
          0.7,
          1,
          -0.001,
          1.001,
          100,
          Number.NaN,
          Number.POSITIVE_INFINITY,
          JSON.parse('"1"'),
          JSON.parse("null"),
        ]);
        const passThreshold = draw.pick(THRESHOLDS);
        const row = finalizeScoreResult(definition(passThreshold), {
          kind: "scored",
          value,
        });
        draw.note(`${String(value)} against ${passThreshold}`);
        if ([0, 0.5, 0.7, 1].includes(value)) {
          draw.saw("scored");
          if (
            row.status !== "scored" ||
            row.value !== value ||
            row.error !== undefined
          )
            return "keeps a usable value";
          if (row.passed !== value >= passThreshold)
            return "derives the verdict";
        } else {
          if (row.status !== "error" || !row.error)
            return "says what was wrong";
          if (row.value !== undefined || row.passed !== undefined)
            return "an error carries no verdict";
        }
      },
      { everyCase: true, maxCases: 44 },
    );
    expect(report.saw["scored"]).toBe(16);
  });

  it("caps free text, and keeps text that fits as written", async () => {
    const report = await checkProperty(
      (draw) => {
        const near = (max: number) =>
          "a".repeat(draw.pick([1, max - 1, max, max + 1, max * 2]));
        const rationale = near(MAX_RATIONALE_LENGTH);
        const error = near(MAX_ERROR_LENGTH);
        const evidence = Array.from(
          {
            length: draw.pick([
              1,
              MAX_EVIDENCE_ENTRIES,
              MAX_EVIDENCE_ENTRIES + 1,
            ]),
          },
          () => near(MAX_EVIDENCE_ENTRY_LENGTH),
        );
        const scored = finalizeScoreResult(definition(1), {
          kind: "scored",
          value: 1,
          rationale,
          evidence,
        });
        const skipped = finalizeScoreResult(definition(1), {
          kind: "skipped",
          rationale,
        });
        const none = finalizeScoreResult(definition(1), {
          kind: "not_applicable",
          rationale,
        });
        const failed = errorScoreResult(definition(1), error);
        if (
          scored.evidence?.length !==
          Math.min(evidence.length, MAX_EVIDENCE_ENTRIES)
        )
          return "keeps the first entries";
        const pairs: [string, string | undefined, number][] = [
          [rationale, scored.rationale, MAX_RATIONALE_LENGTH],
          [rationale, skipped.rationale, MAX_RATIONALE_LENGTH],
          [rationale, none.rationale, MAX_RATIONALE_LENGTH],
          [error, failed.error, MAX_ERROR_LENGTH],
          ...scored.evidence.map((kept, index): [string, string, number] => [
            evidence[index]!,
            kept,
            MAX_EVIDENCE_ENTRY_LENGTH,
          ]),
        ];
        for (const [before, after, max] of pairs) {
          if (before.length <= max) {
            if (after !== before) return "text that fits is kept";
            continue;
          }
          draw.saw("cut");
          if (
            after?.length !== max ||
            !after.endsWith("…") ||
            !before.startsWith(after.slice(0, -1))
          )
            return "long text is cut to the cap and marked";
        }
      },
      { runs: 500, seed: 2 },
    );
    expect(report.saw["cut"]).toBeGreaterThan(300);
  });
});

describe("a score row", () => {
  const PROMPT_HASH = "a".repeat(64);
  const reported = {
    model: ["judge-model"],
    scope: [{ kind: "turn", promptIndex: 2 }],
    promptHash: [PROMPT_HASH],
    judgeTemplateVersion: [0],
    judgeTemplateHash: ["template"],
    evidenceHash: ["evidence"],
    evidenceManifest: [
      {
        version: 1,
        traceComplete: true,
        traceFields: [],
        messageCount: 0,
        spanCount: 0,
        artifactSources: [],
      },
    ],
    evidence: [["quote"]],
    rationale: ["because"],
  } as const;

  it("carries what was reported, falls back to the definition, and adds no empty field", async () => {
    await checkProperty(
      (draw) => {
        const own = {
          ...(draw.choice(1) && { model: "default-model" }),
          ...(draw.choice(1) && {
            scope: { kind: "turn", promptIndex: 0 } as const,
          }),
        };
        const definition = resolveScoreDefinition({
          ...JUDGE,
          role: "advisory",
          ...own,
        });
        if (
          definition.onError !== "ignore" ||
          definition.onSkipped !== "ignore"
        )
          return "an advisory scorer never gates by default";
        const given = Object.fromEntries(
          Object.entries(reported)
            .filter(() => draw.choice(1))
            .map(([key, [value]]) => [key, value]),
        );
        const row = finalizeScoreResult(definition, {
          kind: "scored",
          value: 1,
          ...given,
        });
        draw.note(JSON.stringify({ own, given }));
        const extras = Object.fromEntries(
          Object.entries(row).filter(([key]) => key in reported),
        );
        const sorted = (value: object) =>
          canonicalJson(
            Object.entries(value)
              .map(([key, field]) => [key, field ?? "empty"])
              .sort(),
          );
        if (sorted(extras) !== sorted({ ...own, ...given }))
          return "wrong fields";

        // A row with no score keeps the scope and the definition's own model.
        const scope = "scope" in given ? { scope: reported.scope[0] } : {};
        const unscored = {
          skipped: finalizeScoreResult(definition, {
            kind: "skipped",
            ...scope,
          }),
          not_applicable: finalizeScoreResult(definition, {
            kind: "not_applicable",
            ...scope,
          }),
          error: finalizeScoreResult(definition, {
            kind: "scored",
            value: 2,
            ...scope,
          }),
        };
        for (const [status, row] of Object.entries(unscored)) {
          const kept = Object.fromEntries(
            Object.entries(row).filter(([key]) => key in reported),
          );
          if (
            row.status !== status ||
            sorted(kept) !== sorted({ ...own, ...scope })
          )
            return `wrong fields on a row that is ${status}`;
        }
      },
      { everyCase: true, maxCases: 2048 },
    );
  });

  it.each([
    [new Error("down"), "down"],
    [new TypeError(""), "TypeError"],
    ["plain", "plain"],
    ["  ", "unknown error"],
    [undefined, "undefined"],
    [[], "unknown error"],
  ])("says what %j was", (thrown, said) => {
    const definition = resolveScoreDefinition(JUDGE);
    expect(errorScoreResult(definition, thrown).error).toBe(said);
  });

  // Known failure: the cut counts UTF-16 units, so it can keep half an emoji.
  it.fails("never cuts a character in half", async () => {
    await checkProperty(
      (draw) => {
        const definition = resolveScoreDefinition(JUDGE);
        const text = "a".repeat(MAX_ERROR_LENGTH - draw.choice(4)) + "😀😀😀";
        const { error = "" } = errorScoreResult(definition, text);
        draw.note(error.slice(-4));
        if (error.length > MAX_ERROR_LENGTH) return "too long";
        if (/\p{Surrogate}/u.test(error)) return "half a character";
      },
      { everyCase: true, maxCases: 4 },
    );
  });
});
