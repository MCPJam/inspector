import { describe, expect, it } from "vitest";
import { WebRouteError } from "../../../routes/web/errors.js";
import { clientPageFromBody } from "../client-page-body.js";

describe("clientPageFromBody", () => {
  it("is absent when the request carries none", () => {
    expect(clientPageFromBody(undefined)).toBeUndefined();
    expect(clientPageFromBody(null)).toBeUndefined();
  });

  it("keeps the stamp's version and bundle and leaves everything else behind", () => {
    expect(
      clientPageFromBody({
        version: "1",
        bundle: "3.33.0+web@1766318400000",
        page: "playground",
      }),
    ).toEqual({ version: "1", bundle: "3.33.0+web@1766318400000" });
  });

  it("keeps the longest stamp the backend stores", () => {
    const stamp = { version: "v".repeat(64), bundle: "b".repeat(128) };
    expect(clientPageFromBody(stamp)).toEqual(stamp);
  });

  it("answers 400 for a stamp the backend would drop", () => {
    for (const value of [
      "1",
      true,
      ["1", "bundle"],
      { version: "1" },
      { bundle: "3.33.0+web" },
      { version: "", bundle: "3.33.0+web" },
      { version: "1", bundle: "  " },
      { version: 1, bundle: "3.33.0+web" },
      { version: "v".repeat(65), bundle: "3.33.0+web" },
      { version: "1", bundle: "b".repeat(129) },
    ]) {
      let thrown: unknown;
      try {
        clientPageFromBody(value);
      } catch (error) {
        thrown = error;
      }
      expect(thrown, JSON.stringify(value)).toBeInstanceOf(WebRouteError);
      expect((thrown as WebRouteError).status).toBe(400);
    }
  });
});
