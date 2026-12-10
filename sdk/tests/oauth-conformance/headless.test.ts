import { completeHeadlessAuthorization } from "../../src/oauth-conformance/auth-strategies/headless.js";
import type { TrackedRequestFn } from "../../src/oauth-conformance/types.js";

const redirectUrl = "http://127.0.0.1:3333/callback";
const issuer = "https://auth.example.com";

/** An authorize endpoint that sends the browser straight to the callback. */
const redirectsToCallback =
  (query: string): TrackedRequestFn =>
  async () => ({
    ok: false,
    status: 302,
    statusText: "Found",
    headers: { location: `${redirectUrl}?${query}` },
    body: undefined,
  });

describe("completeHeadlessAuthorization callback iss (S306)", () => {
  it.each([
    {
      failure: "an OAuth error",
      query: "error=access_denied&state=expected-state",
      rejection: /without a code parameter/,
    },
    {
      failure: "a state mismatch",
      query: "code=test-code&state=wrong-state",
      rejection: /Authorization state mismatch/,
    },
  ])(
    "records the iss before $failure fails sign-in",
    async ({ query, rejection }) => {
      const recordCallbackIss = vi.fn();

      await expect(
        completeHeadlessAuthorization({
          authorizationUrl: `${issuer}/authorize`,
          redirectUrl,
          expectedState: "expected-state",
          recordCallbackIss,
          request: redirectsToCallback(
            `${query}&iss=${encodeURIComponent(issuer)}`
          ),
        })
      ).rejects.toThrow(rejection);
      expect(recordCallbackIss).toHaveBeenCalledExactlyOnceWith(issuer);
    }
  );

  it.each([
    {
      callback: "with iss",
      issQuery: `&iss=${encodeURIComponent(issuer)}`,
      iss: issuer,
    },
    { callback: "without iss", issQuery: "", iss: undefined },
  ])(
    "records the iss of a good callback $callback",
    async ({ issQuery, iss }) => {
      const recordCallbackIss = vi.fn();

      await expect(
        completeHeadlessAuthorization({
          authorizationUrl: `${issuer}/authorize`,
          redirectUrl,
          expectedState: "expected-state",
          recordCallbackIss,
          request: redirectsToCallback(
            `code=test-code&state=expected-state${issQuery}`
          ),
        })
      ).resolves.toEqual({ code: "test-code", ...(iss ? { iss } : {}) });
      expect(recordCallbackIss).toHaveBeenCalledExactlyOnceWith(iss);
    }
  );
});
