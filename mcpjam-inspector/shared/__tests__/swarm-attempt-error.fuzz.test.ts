import { followBranches } from "@mcpjam/testing/fuzz";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import { describe, expect, it } from "vitest";

const follow = followBranches(
  "shared/swarm-attempt-error",
  "shared/error-page",
);
const {
  humanizeSwarmAttemptError,
  humanizeSwarmAttemptErrorMessage,
  MAX_ATTEMPT_ERROR_CHARS,
} = await import("../swarm-attempt-error");

/** Fragments of the errors a runner catches, whole ones and torn ones. */
const PIECES = [
  "The model stopped",
  ".",
  " ",
  ": ",
  "\n",
  "x",
  "(",
  ")",
  "{",
  "}",
  '"',
  "https://quick-otter-1.convex.site/turn?key=1",
  "http://",
  "HTTP 502",
  "(provider_error)",
  "(user_rate_limit, HTTP 429)",
  "(HTTP 502)",
  "(timeout)",
  "swarm-agent https://quick-otter-1.convex.site/turn failed (429): ",
  "Backend stream error: 503 ",
  "<!doctype html>",
  "<html>",
  "<!--",
  "-->",
  "Model tried to call unavailable tool 'a'",
  "'",
  '{"ok":false,"code":"user_rate_limit","error":"Daily limit reached.","details":"Try again in 5 minutes."}',
  '{"error":"https://quick-otter-1.convex.site"}',
  '{"error":"{}"}',
  '{"message":"Retry: https://quick-otter-1.convex.site. Or wait."}',
] as const;

const someText = (draw: Draw): string =>
  draw
    .list(6, () => draw.pick(PIECES).repeat([1, 2, 400][draw.choice(2)]!))
    .join("");

describe("any error text a runner can catch", () => {
  it("becomes a short sentence without an address, quickly", async () => {
    await checkProperty(
      (draw) => {
        const raw = someText(draw);
        const { message } = humanizeSwarmAttemptError(raw);
        draw.note(`raw: ${JSON.stringify(raw.slice(0, 200))} (${raw.length})`);
        draw.note(`shown: ${JSON.stringify(message)}`);
        if (!message.trim()) return "always says something";
        if (message.length > 500) return "stays short";
        if (/https?:\/\/\S|quick-otter/i.test(message))
          return "shows no address";
      },
      { runs: 1_000, seed: 1, follow, maxMs: 100 },
    );
  });

  it("takes the colon that led to a link away with it, and keeps the full stop", () => {
    expect(
      humanizeSwarmAttemptErrorMessage(
        "Upgrade to keep going: https://quick-otter-1.convex.site/plan. Or wait.",
      ),
    ).toBe("Upgrade to keep going. Or wait.");
  });

  it.each([undefined, false, "true", 1])(
    "offers more credits only on a plain yes, not on %s",
    (canTopUp) => {
      const refusal = (value: unknown) =>
        humanizeSwarmAttemptError(
          JSON.stringify({ error: "Limit reached.", canTopUp: value }),
        ).canTopUp;
      expect(refusal(canTopUp)).toBeUndefined();
      expect(refusal(true)).toBe(true);
    },
  );

  const said = [
    "The model stopped",
    "Daily MCPJam model limit reached. Try again in 5 minutes.",
    "Model tried to call unavailable tool 'a'",
    "See https://quick-otter-1.convex.site/turn: it failed.",
    "Keep going: https://quick-otter-1.convex.site. Or wait.",
    `${"x".repeat(MAX_ATTEMPT_ERROR_CHARS + 1)} and more`,
    "",
  ];
  const wrapped: ((text: string) => string)[] = [
    (text) => text,
    (text) => `${text} (provider_error)`,
    (text) => `${text} (user_rate_limit, HTTP 429)`,
    (text) => `Backend stream error: 503 ${text}`,
    (error) => JSON.stringify({ error }),
    (error) => JSON.stringify({ message: error, details: "Retry." }),
    (error) =>
      `swarm-agent https://quick-otter-1.convex.site/turn failed (429): ${JSON.stringify({ code: "user_rate_limit", error })}`,
  ];
  const readsTheSame = (sentences: string[]) =>
    checkProperty(
      (draw) => {
        const stored = humanizeSwarmAttemptErrorMessage(
          draw.pick(wrapped)(draw.pick(sentences)),
        );
        const shown = humanizeSwarmAttemptErrorMessage(stored);
        draw.note(`stored: ${JSON.stringify(stored)}`);
        draw.note(`shown: ${JSON.stringify(shown)}`);
        if (shown !== stored) return "a stored sentence is left alone";
      },
      { everyCase: true, maxCases: 100 },
    );

  it("reads the same after it was stored, however it arrived", async () => {
    await readsTheSame(said);
  });

  // PP-447: known bugs. The first is stored as an empty message, the second
  // with a space at its end.
  it.fails.each([
    ["it is only an address", "https://quick-otter-1.convex.site"],
    [
      "it is cut at a space",
      `${"x".repeat(MAX_ATTEMPT_ERROR_CHARS - 1)} and more`,
    ],
  ])("reads the same after it was stored when %s", async (_when, sentence) => {
    await readsTheSame([sentence]);
  });
});
