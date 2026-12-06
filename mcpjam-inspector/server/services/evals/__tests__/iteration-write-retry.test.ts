import { ConvexError } from "convex/values";
import { describe, expect, it, vi } from "vitest";

import { retryIterationWrite } from "../iteration-write-retry.js";

const noWait = { sleep: async () => {} };
// What production returns when the mutation's OCC retries ran out (PLB-631).
const masked = () => new Error("[Request ID: 6b20214b2f1da84e] Server Error");

describe("retryIterationWrite", () => {
  it("retries a masked Convex Server Error until the write lands", async () => {
    const write = vi
      .fn()
      .mockRejectedValueOnce(masked())
      .mockRejectedValueOnce(masked())
      .mockResolvedValueOnce("ok");

    await expect(retryIterationWrite("it_1", write, noWait)).resolves.toBe(
      "ok",
    );
    expect(write).toHaveBeenCalledTimes(3);
  });

  it("retries the OCC text a dev deployment shows", async () => {
    const write = vi
      .fn()
      .mockRejectedValueOnce(
        new Error(
          '[Request ID: 1] Server Error\nUncaught Error: Documents read from or written to the "testSuiteRun" table changed while this mutation was being run and on every subsequent retry.',
        ),
      )
      .mockResolvedValueOnce(undefined);

    await retryIterationWrite("it_1", write, noWait);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("gives up after the control-plane attempts and rethrows the failure", async () => {
    const write = vi.fn().mockRejectedValue(masked());

    await expect(retryIterationWrite("it_1", write, noWait)).rejects.toThrow(
      "Server Error",
    );
    expect(write).toHaveBeenCalledTimes(3);
  });

  it.each([
    [
      "a refusal the backend coded",
      new ConvexError({ code: "EVAL_RUN_CONFIG_CONFLICT" }),
    ],
    [
      "a validation error the fallback reads",
      new Error(
        "[Request ID: 1] Server Error\nArgumentValidationError: Object contains extra field `infraError` that is not in the validator.",
      ),
    ],
    ["a dev not-found", new Error("Iteration not found")],
  ])("does not retry %s", async (_label, error) => {
    const write = vi.fn().mockRejectedValue(error);

    await expect(retryIterationWrite("it_1", write, noWait)).rejects.toBe(
      error,
    );
    expect(write).toHaveBeenCalledTimes(1);
  });
});
