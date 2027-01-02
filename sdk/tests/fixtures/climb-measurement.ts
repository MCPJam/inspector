import type { PlatformClimbRoundMeasurement } from "../../src/platform/climb-types.js";

const after = { passed: 17, total: 20, tokensPerTask: 700, tokensPerPass: 720 };
const now = { passed: 17, total: 20, tokens: 14000, passedTokens: 12240 };

export const measurement: PlatformClimbRoundMeasurement = {
  version: 2,
  target: "tokens",
  parent: {
    status: "insufficient_evidence",
    reasons: ["missing_coverage"],
    next: "add_matched_cases",
    before: { passed: 17, total: 20, tokensPerTask: 900, tokensPerPass: 960 },
    after,
    cases: [
      {
        key: "search",
        before: { passed: 17, total: 20, tokens: 18000, passedTokens: 16320 },
        after: now,
        quality: 0,
        saving: 200,
      },
    ],
    missingCases: [],
    repeat: ["search"],
    independentFamilies: 1,
  },
  original: {
    status: "insufficient_evidence",
    reasons: ["missing_tokens", "missing_coverage"],
    next: "repair_evidence",
    before: { passed: 14, total: 20, tokensPerTask: null, tokensPerPass: null },
    after,
    cases: [
      {
        key: "search",
        before: { passed: 14, total: 20, tokens: null, passedTokens: null },
        after: now,
        quality: 0.15,
        saving: null,
      },
    ],
    missingCases: [],
    repeat: ["search"],
    independentFamilies: 1,
  },
};
