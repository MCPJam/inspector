import { describe, expect, it } from "vitest";
import {
  isWorkosKeyRelayConfigured,
  resolveWorkosKeyRelay,
  WorkosKeyRelayConfigError,
} from "../workos-key-relay.js";

const URL_ = "https://relay.example/workos-relay/qa-demo";
const TOKEN = "jr_token";

describe("resolveWorkosKeyRelay", () => {
  it("is off when neither setting is present, as in production", () => {
    expect(resolveWorkosKeyRelay({})).toBeNull();
    expect(
      resolveWorkosKeyRelay({ WORKOS_API_KEY: "sk_test_admin" }),
    ).toBeNull();
    expect(isWorkosKeyRelayConfigured({})).toBe(false);
  });

  it("returns the relay URL, without a trailing slash, and its token", () => {
    expect(
      resolveWorkosKeyRelay({
        WORKOS_KEY_RELAY_URL: `${URL_}/`,
        WORKOS_KEY_RELAY_TOKEN: TOKEN,
      }),
    ).toEqual({ baseUrl: URL_, token: TOKEN });
  });

  it("refuses half a relay instead of falling back to the admin key", () => {
    for (const env of [
      { WORKOS_KEY_RELAY_URL: URL_, WORKOS_API_KEY: "sk_test_admin" },
      { WORKOS_KEY_RELAY_TOKEN: TOKEN, WORKOS_API_KEY: "sk_test_admin" },
    ]) {
      expect(isWorkosKeyRelayConfigured(env)).toBe(true);
      expect(() => resolveWorkosKeyRelay(env)).toThrow(
        WorkosKeyRelayConfigError,
      );
    }
  });

  it("accepts only an https URL with no query, fragment or credentials", () => {
    for (const url of [
      "http://relay.example/workos-relay/qa-demo",
      `${URL_}?env=qa`,
      `${URL_}#frag`,
      "https://user:pass@relay.example/workos-relay/qa-demo",
      "not a url",
    ]) {
      expect(() =>
        resolveWorkosKeyRelay({
          WORKOS_KEY_RELAY_URL: url,
          WORKOS_KEY_RELAY_TOKEN: TOKEN,
        }),
      ).toThrow(WorkosKeyRelayConfigError);
    }
  });
});
