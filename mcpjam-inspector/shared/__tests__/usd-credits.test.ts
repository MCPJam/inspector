import { checkProperty, type Draw } from "@mcpjam/testing/property";
import { describe, expect, it } from "vitest";
import {
  creditsToUsdString,
  usdNumberToCredits,
  usdStringToCredits,
} from "../usd-credits";

/** 5 and 9 come up more often, because they are where rounding happens. */
const digits = (draw: Draw, max: number) =>
  draw.list(max, () => draw.pick([..."012345678955999"])).join("");

/** Whole-number arithmetic, so no float rounding can hide in the answer. */
function exactCents(whole: string, fraction: string): number {
  const amount = BigInt((whole || "0") + fraction);
  const scale = 10n ** BigInt(fraction.length);
  return Number((amount * 200n + scale) / (scale * 2n));
}

/**
 * A cap sent as text and the same cap sent as a number must land on the same
 * credit, so both are checked against the same exact answer.
 */
describe("dollars to credits", () => {
  // `Math.round(usd * 100)` gets the first wrong, and adding `Number.EPSILON`
  // gets the second wrong. The last two print with an exponent.
  it.each([
    [1.005, 101],
    [10.075, 1008],
    [4e-7, 0],
    [2e21, 2e23],
  ])("turns $%s into %s credits", (usd, credits) => {
    expect(usdNumberToCredits(usd)).toBe(credits);
  });

  it("rounds what was typed to the nearest cent, half up", async () => {
    const report = await checkProperty(
      (draw) => {
        const whole = digits(draw, 8);
        const fraction = digits(draw, 6);
        if (whole + fraction === "") draw.skip();
        const typed = draw.pick([
          fraction ? `${whole}.${fraction}` : whole,
          `${whole}.${fraction}`,
          `  ${whole}.${fraction} `,
        ]);
        const want = exactCents(whole, fraction);
        const got = usdStringToCredits(typed);
        draw.note(`"${typed}" gave ${got}, want ${want}`);
        if (/^\d\d50*$/.test(fraction)) draw.saw("exactly half a cent");
        if (/^\d\d4/.test(fraction)) draw.saw("just under half a cent");
        if (/^995/.test(fraction)) draw.saw("carries into the dollars");
        if (got !== want) return "the nearest cent, half up";
      },
      { runs: 20_000, seed: 1 },
    );
    expect(report.saw["exactly half a cent"]).toBeGreaterThan(100);
    expect(report.saw["just under half a cent"]).toBeGreaterThan(100);
    expect(report.saw["carries into the dollars"]).toBeGreaterThan(50);
  });

  it("gives a JSON number the same credits as the text it was written as", async () => {
    const report = await checkProperty(
      (draw) => {
        const whole = String(draw.choice(10 ** draw.choice(6) - 1));
        const fraction = digits(draw, 5);
        const sent = Number(`${whole}.${fraction}`);
        // $0 is an amount here; the backend is what refuses a cap under $1.
        if (sent === 0) draw.saw("zero");
        if (sent > 0 && sent < 1) draw.saw("under a dollar");
        draw.note(`sent ${whole}.${fraction}`);
        if (usdNumberToCredits(sent) !== exactCents(whole, fraction)) {
          return "the number and the text agree";
        }
      },
      { runs: 20_000, seed: 2 },
    );
    expect(report.saw.zero).toBeGreaterThan(100);
    expect(report.saw["under a dollar"]).toBeGreaterThan(100);
  });

  it("reads back every amount it writes into a form field", async () => {
    expect(creditsToUsdString(1050)).toBe("10.50");
    await checkProperty(
      (draw) => {
        const credits = draw.choice(10 ** draw.choice(11));
        draw.note(`${credits} credits`);
        if (usdStringToCredits(creditsToUsdString(credits)) !== credits) {
          return "credits survive the form field";
        }
      },
      { runs: 5_000, seed: 3 },
    );
  });

  // `Number("")` is 0, so a blank field would otherwise read as $0.
  it("refuses text that is no amount, a blank field included", async () => {
    const report = await checkProperty(
      (draw) => {
        const typed = draw
          .list(6, () => draw.pick([" ", "-", ".", "a", ",", "$", "0", "5"]))
          .join("");
        // Digits with at most one point, the only amounts this alphabet spells.
        const isAmount = /^\s*(\d+\.?\d*|\.\d+)\s*$/.test(typed);
        const got = usdStringToCredits(typed);
        draw.note(`"${typed}" gave ${got}`);
        draw.saw(isAmount ? "amount" : "not an amount");
        // "-0" is the one signed text that names an amount a cap can hold.
        if (/^\s*-(0+\.?0*|\.0+)\s*$/.test(typed)) draw.skip();
        if ((got !== null) !== isAmount) return "null exactly for no amount";
      },
      { runs: 20_000, seed: 4 },
    );
    expect(report.saw.amount).toBeGreaterThan(1_000);
    expect(report.saw["not an amount"]).toBeGreaterThan(1_000);
  });

  it("refuses a negative or non-finite number", () => {
    for (const usd of [-1, -0.001, NaN, Infinity, -Infinity]) {
      expect(usdNumberToCredits(usd), String(usd)).toBeNull();
    }
    for (const typed of ["9".repeat(400), "Infinity"]) {
      expect(usdStringToCredits(typed), typed).toBeNull();
    }
  });
});
