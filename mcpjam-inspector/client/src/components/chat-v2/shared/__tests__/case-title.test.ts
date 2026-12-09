import { describe, expect, it } from "vitest";
import { seedTitleFromPrompt } from "../case-title";

/**
 * The same cases `propose_eval_case` titles in the SDK's own tests, so the
 * name the dialog seeds is the name the proposal gives the draft.
 */
describe("seedTitleFromPrompt", () => {
  it.each([
    [
      "cuts a long first sentence at the last whole word that fits",
      "Find me the cheapest morning flight from Santiago to Lima on the next Tuesday, with a window seat",
      "Find me the cheapest morning flight from Santiago to Lima on the next Tuesday…",
    ],
    [
      "ends at the first sentence when that fits",
      "Book me a flight to Lima. Pick the cheapest morning departure and pay with the card saved on my account.",
      "Book me a flight to Lima.",
    ],
    [
      "keeps a prompt that fits as it is",
      "Book me a flight to Lima. Use my saved card.",
      "Book me a flight to Lima. Use my saved card.",
    ],
    ["takes the first line", "Draw a dog\nthen colour it brown", "Draw a dog"],
    ["is empty for no prompt", undefined, ""],
  ])("%s", (_label, prompt, title) => {
    expect(seedTitleFromPrompt(prompt)).toBe(title);
  });

  it("never cuts a word in half", () => {
    const title = seedTitleFromPrompt(
      "Use the echo tool to say hello, then ask me which colour I like and wait for my answer so call back",
    );
    expect(title).toBe(
      "Use the echo tool to say hello, then ask me which colour I like and wait for my…",
    );
  });
});
