import { gradeIssAdvertisedWhenSent } from "../../src/oauth-conformance/checks/oauth-iss-advertised-when-sent.js";

const base = {
  protocolVersion: "2026-07-28",
  noOAuth: false,
  clientCredentials: false,
  authorizationResponse: { iss: "https://auth.example.com" },
  metadata: { authorization_response_iss_parameter_supported: true },
};

describe("S306: grading iss against the metadata", () => {
  it("passes when the response has iss and the metadata says true", () => {
    expect(gradeIssAdvertisedWhenSent(base)).toEqual({ status: "passed" });
  });

  it("fails when the metadata has no field", () => {
    expect(gradeIssAdvertisedWhenSent({ ...base, metadata: {} })).toEqual({
      status: "failed",
      error: {
        message:
          "The authorization response had iss, but the authorization server metadata has no authorization_response_iss_parameter_supported. Set it to true.",
      },
    });
  });

  it("fails when no metadata document was read", () => {
    expect(
      gradeIssAdvertisedWhenSent({ ...base, metadata: undefined }).status
    ).toBe("failed");
  });

  it.each([false, "true", 1, null])(
    "fails when the metadata sets the field to %j",
    (value) => {
      expect(
        gradeIssAdvertisedWhenSent({
          ...base,
          metadata: { authorization_response_iss_parameter_supported: value },
        })
      ).toEqual({
        status: "failed",
        error: {
          message: `The authorization response had iss, but the authorization server metadata sets authorization_response_iss_parameter_supported to ${JSON.stringify(value)}. Set it to true.`,
        },
      });
    }
  );

  it.each([
    [{}, "no field"],
    [{ authorization_response_iss_parameter_supported: true }, "true"],
  ])("skips when the response has no iss (metadata: %j)", (metadata) => {
    expect(
      gradeIssAdvertisedWhenSent({
        ...base,
        authorizationResponse: {},
        metadata,
      })
    ).toMatchObject({ status: "skipped", skipReason: "not-applicable" });
  });

  it("warns when no authorization response was seen", () => {
    expect(
      gradeIssAdvertisedWhenSent({ ...base, authorizationResponse: undefined })
    ).toMatchObject({ status: "skipped", skipReason: "could-not-run" });
  });

  it("skips for a server with no OAuth", () => {
    expect(
      gradeIssAdvertisedWhenSent({
        ...base,
        noOAuth: true,
        authorizationResponse: undefined,
      })
    ).toMatchObject({ status: "skipped", skipReason: "not-applicable" });
  });

  it("skips for client credentials, which have no authorization response", () => {
    expect(
      gradeIssAdvertisedWhenSent({
        ...base,
        clientCredentials: true,
        authorizationResponse: undefined,
      })
    ).toMatchObject({ status: "skipped", skipReason: "not-applicable" });
  });

  it.each(["2025-03-26", "2025-06-18", "2025-11-25"])(
    "skips every case on %s, which has no such rule",
    (protocolVersion) => {
      for (const authorizationResponse of [
        base.authorizationResponse,
        {},
        undefined,
      ]) {
        expect(
          gradeIssAdvertisedWhenSent({
            ...base,
            protocolVersion,
            authorizationResponse,
            metadata: {},
          })
        ).toMatchObject({ status: "skipped", skipReason: "not-applicable" });
      }
    }
  );
});
