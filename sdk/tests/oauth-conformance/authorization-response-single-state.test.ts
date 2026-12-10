import { gradeAuthorizationResponseState } from "../../src/oauth-conformance/checks/oauth-authorization-response-single-state.js";

describe("gradeAuthorizationResponseState", () => {
  it("passes one state and fails more than one", () => {
    expect(gradeAuthorizationResponseState({ stateParameterCount: 1 })).toEqual(
      {
        status: "passed",
      }
    );
    expect(gradeAuthorizationResponseState({ stateParameterCount: 2 })).toEqual(
      {
        status: "failed",
        error: {
          message:
            "The authorization response included the state parameter more than once.",
        },
      }
    );
  });

  it("cannot check uniqueness when the callback carries no state", () => {
    expect(gradeAuthorizationResponseState({ stateParameterCount: 0 })).toEqual(
      {
        status: "skipped",
        skipReason: "could-not-run",
        error: { message: "The callback carried no state to check" },
      }
    );
  });

  it("says why it could not run: an earlier failure, or a client that cannot see the callback", () => {
    expect(
      gradeAuthorizationResponseState({ earlierStepFailed: true })
    ).toMatchObject({
      skipReason: "could-not-run",
      error: {
        message:
          "An earlier step failed, so this check did not run. Fix that step and run again.",
      },
    });
    expect(gradeAuthorizationResponseState({})).toMatchObject({
      skipReason: "could-not-run",
      error: {
        message:
          "The client could not see the callback URL to check for repeated state parameters.",
      },
    });
  });

  it("does not apply without an authorization callback", () => {
    expect(
      gradeAuthorizationResponseState({
        notApplicableMessage:
          "Client credentials do not use an authorization callback.",
        stateParameterCount: 2,
      })
    ).toEqual({
      status: "skipped",
      skipReason: "not-applicable",
      error: {
        message: "Client credentials do not use an authorization callback.",
      },
    });
  });
});
