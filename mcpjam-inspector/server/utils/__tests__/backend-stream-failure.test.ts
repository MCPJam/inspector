import { describe, it, expect } from "vitest";
import { originOf } from "@mcpjam/sdk";
import { isAccountLimit } from "../../../shared/swarm-attempt-error.js";
import {
  PROVIDER_NOT_ALLOWLISTED_CODE,
  describeBackendStreamFailure,
  describeStreamErrorChunkFailure,
  isMcpjamOwnedFailureCode,
  isUserOwnedDenialCode,
  parseStreamErrorChunkText,
} from "../mcpjam-stream-handler.js";
import { isAiPolicyRecognizedDenialCode } from "../org-policy-stream-refusal.js";

describe("describeBackendStreamFailure", () => {
  it.each([401, 502])(
    "reads a %i fallback_prohibited as the refused fallback, not a key or an outage",
    (status) => {
      // The legacy eval /stream answers a Gateway failure on a selection that
      // forbids the OpenRouter fallback with this code, keeping the
      // provider's own status. By status alone a 401 blames the user's key
      // and a 502 pages MCPJam; neither is what happened.
      const normalized = describeBackendStreamFailure(
        status,
        "The Gateway attempt for anthropic/claude-sonnet-4.5 failed and this selection does not permit an OpenRouter fallback.",
        "fallback_prohibited",
      );

      expect(normalized.slug).toBe("provider/fallback_prohibited");
      expect(originOf(normalized)).toBe("ambiguous");
    },
  );

  it("owns a 5xx from MCPJam's own backend", () => {
    // The reported bug: a chat turn dying on a hosted 502. There is no Error
    // object at this site — only a non-OK Response — so nothing in the
    // describer can reach it, and before this the user got a raw string with
    // no way to tell our outage from their server's.
    const normalized = describeBackendStreamFailure(502, "Bad Gateway");

    expect(originOf(normalized)).toBe("mcpjam");
  });

  it.each([500, 503, 504])("owns a %i the same way", (status) => {
    expect(originOf(describeBackendStreamFailure(status, "boom"))).toBe("mcpjam");
  });

  it.each([401, 403])(
    "reads a bare %i as a user-owned credential wall",
    (status) => {
      const normalized = describeBackendStreamFailure(status, "invalid api key");

      expect(normalized.slug).toBe("provider/auth_error");
      // With no MCPJam-owned code on the body, a 401 from `/stream` is its own
      // auth gate (`auth_required` — sign in), which the user owns.
      expect(originOf(normalized)).toBe("user_config");
    },
  );

  it("reads a bare 429 as a quota wall", () => {
    const normalized = describeBackendStreamFailure(429, "rate limited");

    expect(normalized.slug).toBe("provider/quota");
    expect(originOf(normalized)).toBe("user_config");
  });

  it(
    "reads a 403 free_tier_model_restricted as the MCPJam allowance, not a credential wall",
    () => {
      // The 2026-09-15 free-allowance gate refuses frontier-priced models on
      // the free bucket with 403. By status alone that is `provider/auth_error`
      // ("the provider rejected the key") — wrong fix, wrong blame.
      const normalized = describeBackendStreamFailure(
        403,
        "This model is not included in the free daily allowance.",
        "free_tier_model_restricted",
      );

      expect(normalized.slug).toBe("provider/mcpjam_limit");
      expect(originOf(normalized)).toBe("user_config");
    },
  );

  // A turn on a retired model, or on a model the org's OpenRouter allowlist
  // leaves out, would page as `internal/unknown` by status alone. The backend
  // is refusing the user's own model choice, as designed.
  it.each([
    [
      "model_retired",
      "This model has been retired and is no longer available on MCPJam. Please switch to a newer model.",
      "provider/model_retired",
    ],
    [
      "model_not_allowed",
      "Model openrouter/anthropic/claude-haiku-5.5 is not in this organization's OpenRouter allowlist",
      "org/model_not_allowed",
    ],
  ])(
    "reads a 400 %s as the user's model choice, not an MCPJam fault",
    (code, message, slug) => {
      const normalized = describeBackendStreamFailure(400, message, code);

      expect(normalized.slug).toBe(slug);
      expect(originOf(normalized)).toBe("user_config");
    },
  );

  it("reads a 413 guest_input_too_large as the guest cap, not an MCPJam fault", () => {
    const normalized = describeBackendStreamFailure(
      413,
      "Guest input is estimated at 57002 tokens, above the 32000 token limit. Disconnect servers, shorten the conversation, or sign in.",
      "guest_input_too_large",
    );

    expect(normalized.slug).toBe("account/guest_input_too_large");
    expect(originOf(normalized)).toBe("user_config");
  });

  it("reads a 422 policy_no_zdr_endpoint as the user's model choice, not an MCPJam fault", () => {
    const normalized = describeBackendStreamFailure(
      422,
      "openai/gpt-5 has no Gateway or OpenRouter endpoint that satisfies the required zero-retention / no-training policy.",
      "policy_no_zdr_endpoint",
    );

    expect(normalized.slug).toBe("provider/no_zdr_endpoint");
    expect(originOf(normalized)).toBe("user_config");
  });

  // The regression this change exists for. `categorizeError` in the backend
  // mirrors the UPSTREAM provider's status onto our own response, so MCPJam's
  // revoked managed key arrives as a 401 and MCPJam's own quota as a 429 —
  // statuses whose catalog origin is `user_config`, which `mcpjam_internal`
  // refuses to promote. A total hosted outage was filed as the user's problem.
  it.each([
    [401, "mcpjam_api_error"],
    [403, "mcpjam_api_error"],
    [429, "mcpjam_rate_limit"],
    [500, "mcpjam_config_error"],
    // Also at 200: the spend-precheck shape is a 200 JSON denial, and an
    // MCPJam-owned code can ride the same envelope.
    [200, "mcpjam_api_error"],
  ])("owns a %i whose body names us via %s", (status, code) => {
    const normalized = describeBackendStreamFailure(status, "boom", code);

    expect(originOf(normalized)).toBe("mcpjam");
  });

  it("keeps the status-derived slug when the code names us", () => {
    // The user-facing copy stays accurate — the provider DID reject the key.
    // Only the ownership verdict changes: it was our key.
    const normalized = describeBackendStreamFailure(
      401,
      "boom",
      "mcpjam_api_error",
    );

    expect(normalized.slug).toBe("provider/auth_error");
  });

  it.each(["user_rate_limit", "auth_required", "invalid_request", undefined])(
    "leaves a %s body on the status verdict",
    (code) => {
      expect(originOf(describeBackendStreamFailure(401, "boom", code))).toBe(
        "user_config",
      );
    },
  );

  it("makes no claim about a 4xx it does not recognize", () => {
    const normalized = describeBackendStreamFailure(400, "bad request");

    expect(originOf(normalized)).toBe("ambiguous");
  });

  it("makes no claim when there is no status at all", () => {
    expect(originOf(describeBackendStreamFailure(undefined, "???"))).toBe(
      "ambiguous",
    );
  });

  it("keeps the status and body in the message for debugging", () => {
    const normalized = describeBackendStreamFailure(502, "upstream gone");

    expect(normalized.rawMessage).toContain("502");
    expect(normalized.rawMessage).toContain("upstream gone");
  });
});

describe("isUserOwnedDenialCode", () => {
  it.each([
    "user_rate_limit",
    "wallet_locked",
    "billing_limit_reached",
    "spend_budget_reached",
    "free_tier_model_restricted",
  ])(
    "exempts the routine 200 denial %s from the internal boundary",
    (code) => {
      // These are the backend working correctly and refusing a request for a
      // user-owned reason. Declaring an internal boundary on them would page
      // the team on every ordinary spend-limit rejection.
      expect(isUserOwnedDenialCode(code)).toBe(true);
    },
  );

  it.each(["mcpjam_rate_limit", "mcpjam_api_error", "mcpjam_config_error"])(
    "does NOT exempt %s, which names US as the responsible party",
    (code) => {
      // The backend's error-code union includes these. A rule of "has any code
      // at all" would exempt precisely the failures most worth paging on.
      expect(isUserOwnedDenialCode(code)).toBe(false);
    },
  );

  it("does not exempt an unrecognized or absent code", () => {
    // An unknown code at HTTP 200 from OUR OWN backend is treated as a fault.
    // A missing entry here costs one investigated alert; the permissive rule
    // costs the blindness this work exists to remove.
    expect(isUserOwnedDenialCode("something_new")).toBe(false);
    expect(isUserOwnedDenialCode(undefined)).toBe(false);
  });
});

describe("provider_not_allowlisted", () => {
  // The backend's wording for a provider MCPJam's hosted gateway has not
  // enabled. It rides a 401/403, so read by status it would be
  // `provider/auth_error` — "update your API key" — for a key never used.
  const detail = JSON.stringify({
    code: PROVIDER_NOT_ALLOWLISTED_CODE,
    message:
      'The "openai" provider is not enabled on MCPJam\'s AI Gateway provider allowlist.',
    statusCode: 403,
    isRetryable: false,
    details:
      "Your team has restricted access to this provider. Update your Provider Allowlist settings to enable it.",
  });

  it.each([401, 403])(
    "reads a non-OK %i carrying the code as the allowlist slug, owned by MCPJam",
    (status) => {
      const normalized = describeBackendStreamFailure(
        status,
        detail,
        PROVIDER_NOT_ALLOWLISTED_CODE,
      );

      expect(normalized.slug).toBe("provider/not_allowlisted");
      expect(originOf(normalized)).toBe("mcpjam");
      expect(normalized.nextSteps.join(" ")).not.toMatch(
        /update your api key/i,
      );
    },
  );

  it("reads the mid-stream error chunk the same way", () => {
    const normalized = describeStreamErrorChunkFailure(
      403,
      detail,
      PROVIDER_NOT_ALLOWLISTED_CODE,
    );

    expect(normalized.slug).toBe("provider/not_allowlisted");
    expect(originOf(normalized)).toBe("mcpjam");
  });

  it("is an MCPJam-owned code, never a user-owned denial", () => {
    expect(isMcpjamOwnedFailureCode(PROVIDER_NOT_ALLOWLISTED_CODE)).toBe(true);
    expect(isUserOwnedDenialCode(PROVIDER_NOT_ALLOWLISTED_CODE)).toBe(false);
  });

  it("round-trips the mid-stream body through the chunk parser", () => {
    expect(parseStreamErrorChunkText(detail)).toMatchObject({
      code: PROVIDER_NOT_ALLOWLISTED_CODE,
      statusCode: 403,
    });
  });
});

describe("context_length_exceeded", () => {
  const sentence =
    "This chat is too long for the model's context window. Reset the chat, have the tool return less, or choose a model with a larger context window.";

  // A hosted refusal reaches the Inspector as a stream error chunk; the JSON
  // path only sees errors thrown before streaming starts.
  it.each([
    ["an error chunk", describeStreamErrorChunkFailure],
    ["a non-OK response", describeBackendStreamFailure],
  ] as const)(
    "reads it from %s as its own slug, never paging",
    (_path, describe) => {
      const normalized = describe(400, sentence, "context_length_exceeded");

      expect(normalized.slug).toBe("provider/context_length_exceeded");
      expect(normalized.title).toBe("Chat too long for this model");
      expect(originOf(normalized)).toBe("user_config");
    },
  );
});

describe("describeStreamErrorChunkFailure", () => {
  it("reads a mid-stream fallback_prohibited chunk as the refused fallback", () => {
    const normalized = describeStreamErrorChunkFailure(
      503,
      "the gateway attempt failed and this selection does not permit an openrouter fallback",
      "fallback_prohibited",
    );

    expect(normalized.slug).toBe("provider/fallback_prohibited");
    expect(originOf(normalized)).toBe("ambiguous");
  });

  it("reads a mid-stream policy_no_zdr_endpoint chunk as the user's model choice", () => {
    const normalized = describeStreamErrorChunkFailure(
      422,
      "the provider refused the zero-retention / no-training flags for openai/gpt-5",
      "policy_no_zdr_endpoint",
    );

    expect(normalized.slug).toBe("provider/no_zdr_endpoint");
    expect(originOf(normalized)).toBe("user_config");
  });

  it.each(["mcpjam_api_error", "mcpjam_rate_limit", "mcpjam_config_error"])(
    "owns a mid-stream failure whose code names us (%s)",
    (code) => {
      expect(
        originOf(describeStreamErrorChunkFailure(500, "boom", code)),
      ).toBe("mcpjam");
    },
  );

  // The whole reason this is a SEPARATE classifier. On the non-OK path the
  // status is our own backend's, so a 5xx is our outage. In an error CHUNK it
  // is the field the backend copied off the upstream provider's error, so an
  // Anthropic 503 arrives as `statusCode: 503`. Same number, opposite meaning.
  it.each([500, 502, 503, 529])(
    "does NOT claim a %i that came from the upstream provider",
    (status) => {
      expect(
        originOf(describeStreamErrorChunkFailure(status, "overloaded", "provider_error")),
      ).toBe("ambiguous");
    },
  );

  it("keeps the paired non-OK classifier owning the same status", () => {
    // Guards the split: if these two ever agree on a bare 503, one of them is
    // reading the status against its own delivery path.
    expect(originOf(describeBackendStreamFailure(503, "boom"))).toBe("mcpjam");
    expect(originOf(describeStreamErrorChunkFailure(503, "boom"))).toBe(
      "ambiguous",
    );
  });

  it("still reads a provider credential wall from the status", () => {
    const normalized = describeStreamErrorChunkFailure(401, "bad key");

    expect(normalized.slug).toBe("provider/auth_error");
    expect(originOf(normalized)).toBe("user_config");
  });
});

describe("parseStreamErrorChunkText", () => {
  it("reads the mid-stream shape, which uses `message` and an upstream status", () => {
    // NOT the `{ok, code, error, details}` shape of the non-OK path — this is
    // what `toUIMessageStreamResponse({onError})` serializes.
    const parsed = parseStreamErrorChunkText(
      JSON.stringify({
        code: "mcpjam_api_error",
        message: "MCPJam is experiencing a configuration issue.",
        statusCode: 401,
        isRetryable: false,
        details: "invalid api key",
      }),
    );

    expect(parsed).toEqual({
      code: "mcpjam_api_error",
      message: "MCPJam is experiencing a configuration issue.",
      statusCode: 401,
      isRetryable: false,
      details: "invalid api key",
    });
  });

  it("falls back to the raw text when the chunk is not JSON", () => {
    // Any other producer's error chunk — the text the client used to be
    // handed verbatim stays the display message.
    expect(parseStreamErrorChunkText("something broke")).toEqual({
      message: "something broke",
    });
  });

  it("falls back to the raw text when the JSON carries no usable message", () => {
    const raw = JSON.stringify({ code: "provider_error" });

    expect(parseStreamErrorChunkText(raw)).toEqual({
      message: raw,
      code: "provider_error",
    });
  });

  it("ignores non-string / non-number fields rather than trusting them", () => {
    const raw = JSON.stringify({ code: 7, message: "  ", statusCode: "503" });

    expect(parseStreamErrorChunkText(raw)).toEqual({ message: raw });
  });
});

describe("isMcpjamOwnedFailureCode", () => {
  it.each(["mcpjam_rate_limit", "mcpjam_api_error", "mcpjam_config_error"])(
    "claims %s, which the backend itself marks 'not user's fault'",
    (code) => {
      expect(isMcpjamOwnedFailureCode(code)).toBe(true);
    },
  );

  it.each([
    "user_rate_limit",
    "wallet_locked",
    "auth_required",
    "provider_rate_limit",
    "provider_error",
    "invalid_model",
  ])("does not claim the user- or provider-owned code %s", (code) => {
    expect(isMcpjamOwnedFailureCode(code)).toBe(false);
  });

  it("does not claim an unrecognized or absent code", () => {
    // Allowlist, not a `mcpjam_` prefix rule: a new backend code must be read
    // and classified rather than inheriting a page from its name.
    expect(isMcpjamOwnedFailureCode("mcpjam_something_new")).toBe(false);
    expect(isMcpjamOwnedFailureCode(undefined)).toBe(false);
  });

  it("is disjoint from the user-owned set", () => {
    const ours = ["mcpjam_rate_limit", "mcpjam_api_error", "mcpjam_config_error"];
    const theirs = ["user_rate_limit", "wallet_locked", "org_rate_limit"];
    for (const code of ours) {
      expect(isUserOwnedDenialCode(code)).toBe(false);
    }
    for (const code of theirs) {
      expect(isMcpjamOwnedFailureCode(code)).toBe(false);
    }
  });
});

describe("the organization AI-key policy's refusals", () => {
  const CASES: Array<[string, number, string, string]> = [
    ["org_keys_required", 403, "org/keys_required", "user_config"],
    ["org_model_unconfigured", 422, "org/model_unconfigured", "user_config"],
    ["org_runtime_unsupported", 422, "org/runtime_unsupported", "user_config"],
    ["ai_scope_unresolved", 403, "org/scope_unresolved", "user_config"],
    ["ai_key_policy_unavailable", 503, "org/key_policy_unavailable", "mcpjam"],
    ["provider_auth_failed", 422, "org/provider_auth_failed", "user_config"],
    ["provider_unavailable", 503, "org/provider_unavailable", "ambiguous"],
  ];

  it.each(CASES)(
    "reads a non-OK %s (HTTP %i) as its own slug, never the status verdict",
    (code, status, slug, origin) => {
      const normalized = describeBackendStreamFailure(
        status,
        JSON.stringify({ ok: false, code, error: "Refused." }),
        code,
      );
      expect(normalized.slug).toBe(slug);
      expect(originOf(normalized)).toBe(origin);
      // Never a credential wall, an account limit or an MCPJam outage by status.
      expect(normalized.slug).not.toBe("provider/auth_error");
      expect(normalized.slug).not.toMatch(
        /mcpjam_limit|mcpjam_platform_budget/,
      );
    },
  );

  it.each(CASES)(
    "reads a mid-stream %s chunk the same way",
    (code, status, slug, origin) => {
      const normalized = describeStreamErrorChunkFailure(status, "x", code);
      expect(normalized.slug).toBe(slug);
      expect(originOf(normalized)).toBe(origin);
    },
  );

  it("maps credential_missing only on /stream/org", () => {
    expect(
      describeBackendStreamFailure(422, "x", "credential_missing", {
        endpointPath: "/stream/org",
      }).slug,
    ).toBe("org/credential_missing");
    expect(
      describeStreamErrorChunkFailure(422, "x", "credential_missing", {
        endpointPath: "/stream/org",
      }).slug,
    ).toBe("org/credential_missing");
    // On the hosted route the code is not the org connection's.
    expect(
      describeBackendStreamFailure(422, "x", "credential_missing", {
        endpointPath: "/stream",
      }).slug,
    ).not.toBe("org/credential_missing");
  });

  it("reads provider_not_configured on /stream/org as the org's missing credential", () => {
    const onOrg = { endpointPath: "/stream/org" };
    for (const normalized of [
      describeBackendStreamFailure(422, "x", "provider_not_configured", onOrg),
      describeStreamErrorChunkFailure(
        422,
        "x",
        "provider_not_configured",
        onOrg,
      ),
    ]) {
      expect(normalized.slug).toBe("org/credential_missing");
      expect(originOf(normalized)).toBe("user_config");
    }
    expect(isAiPolicyRecognizedDenialCode("provider_not_configured")).toBe(
      true,
    );
    expect(
      describeBackendStreamFailure(422, "x", "provider_not_configured", {
        endpointPath: "/stream",
      }).slug,
    ).not.toBe("org/credential_missing");
  });

  it("recognizes every refusal but the policy-read failure as an expected denial", () => {
    for (const [code] of CASES) {
      expect(isAiPolicyRecognizedDenialCode(code)).toBe(
        code !== "ai_key_policy_unavailable",
      );
    }
    expect(isAiPolicyRecognizedDenialCode("credential_missing")).toBe(true);
    expect(isAiPolicyRecognizedDenialCode("user_rate_limit")).toBe(false);
    expect(isAiPolicyRecognizedDenialCode(undefined)).toBe(false);
  });

  it("is never an account-owned denial or an MCPJam-owned failure", () => {
    for (const [code] of CASES) {
      // Not in USER_OWNED_DENIAL_CODES: that set mirrors the account-limit
      // vocabulary, and an org that requires its own keys has hit no limit.
      expect(isUserOwnedDenialCode(code)).toBe(false);
      expect(isMcpjamOwnedFailureCode(code)).toBe(false);
      expect(isAccountLimit(`Refused. (${code}, HTTP 403)`, code)).toBe(false);
    }
  });
});
