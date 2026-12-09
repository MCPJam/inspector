import { gradeAuthorizationResponseCode } from "../../src/oauth-conformance/checks/oauth-authorization-response-single-code.js";

describe("gradeAuthorizationResponseCode", () => {
  it("cannot check uniqueness when the callback carries no code", () => {
    expect(
      gradeAuthorizationResponseCode({ applicable: true, codeParameterCount: 0 }),
    ).toEqual({
      status: "skipped",
      skipReason: "could-not-run",
      error: { message: "The callback carried no code to check" },
    });
  });
});
