import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ERROR_CATALOG } from "@mcpjam/sdk/browser";
import { humanizeSwarmAttemptError } from "@/shared/swarm-attempt-error";
import {
  SPONSORSHIP_REJECTED_MESSAGE,
  SPONSORSHIP_UNCONFIRMED_MESSAGE,
  SWARM_SPONSORSHIP_REJECTED_CODE,
} from "@/shared/swarm-sponsorship";
import {
  describeProviderRateLimit,
  describeSwarmAttemptFailure,
  providerLabelForModelId,
} from "../session-rate-limit";

describe("providerLabelForModelId", () => {
  it("names a provider the model id actually declares", () => {
    expect(providerLabelForModelId("anthropic/claude-opus-5")).toBe(
      "Anthropic",
    );
    expect(providerLabelForModelId("openai/gpt-5")).toBe("OpenAI");
  });

  it("names an org provider by its slug", () => {
    expect(providerLabelForModelId("custom:Acme Models:llama-3")).toBe(
      "Acme Models",
    );
  });

  it("stays generic for a bare id rather than blaming Ollama", () => {
    // `classifyModelIdProvider` is total: every unprefixed id falls through to
    // `ollama`. Naming a provider we only defaulted to would blame the wrong
    // vendor for someone else's throttle.
    expect(providerLabelForModelId("llama-3.1-70b")).toBe("Your provider");
    expect(providerLabelForModelId("some-unknown-model")).toBe("Your provider");
  });

  it("still names Ollama when the id says so outright", () => {
    expect(providerLabelForModelId("ollama/llama-3.1")).toBe("Ollama");
  });

  it("stays generic for a missing or blank id", () => {
    expect(providerLabelForModelId(undefined)).toBe("Your provider");
    expect(providerLabelForModelId("   ")).toBe("Your provider");
  });
});

describe("describeProviderRateLimit", () => {
  it("uses the copy written for this failure, with the provider filled in", () => {
    const normalized = describeProviderRateLimit("Anthropic");
    expect(normalized.title).toBe("Your provider hit its limit");
    expect(normalized.oneLine).toBe(
      "Anthropic rate-limited this key. Retry again later or switch models.",
    );
  });

  it("reads correctly with the generic label too", () => {
    expect(describeProviderRateLimit("Your provider").oneLine).toBe(
      "Your provider rate-limited this key. Retry again later or switch models.",
    );
  });

  it("takes slug, severity, origin and docs from the catalog entry", () => {
    // Asserted against the catalog rather than restated here: a literal would
    // keep this test green while the card drifted away from how every other
    // quota failure renders. Amber and user-owned is what it must stay.
    const entry = ERROR_CATALOG["provider/quota"];
    const normalized = describeProviderRateLimit("Anthropic");
    expect(normalized.slug).toBe(entry.slug);
    expect(normalized.severity).toBe(entry.severity);
    expect(normalized.origin).toBe(entry.origin);
    expect(normalized.docsAnchor).toBe(entry.docsAnchor);
    expect(entry.severity).toBe("warning");
  });

  it("offers no MCPJam purchase, which would be a false promise", () => {
    // No spend on MCPJam lifts a limit the user's own provider imposed.
    // Upgrading that provider's own plan is fair advice and stays.
    const steps = describeProviderRateLimit("Anthropic").nextSteps.join(" ");
    expect(steps).not.toMatch(/credit|top up|byok|mcpjam/i);
  });
});

describe("describeSwarmAttemptFailure", () => {
  it("points to Replay when the session has recorded app interactions", () => {
    const error = describeSwarmAttemptFailure(
      "Error: View is unavailable",
      undefined,
      "Your provider",
      undefined,
      "session-with-replay",
    );
    expect(error.oneLine).toContain("Open Replay to review recorded interactions.");
  });

  it.each([SPONSORSHIP_REJECTED_MESSAGE, SPONSORSHIP_UNCONFIRMED_MESSAGE])(
    "preserves the recorded billing guidance after a sponsorship rejection",
    (message) => {
      expect(
        describeSwarmAttemptFailure(
          message,
          SWARM_SPONSORSHIP_REJECTED_CODE,
          "Your provider",
        ),
      ).toMatchObject({
        title: "Couldn't complete the session",
        oneLine: message,
        nextSteps: [],
        rawMessage: message,
        rawCode: SWARM_SPONSORSHIP_REJECTED_CODE,
      });
    },
  );
  it("uses calm copy for rerunnable authentication and preserves diagnostics", () => {
    expect(describeSwarmAttemptFailure("Sign in again.", "xaa_reauth_required", "Anthropic")).toMatchObject({
      severity: "info", oneLine: "Sign in again.", rawMessage: "Sign in again.", rawCode: "xaa_reauth_required",
    });
  });
  it.each([
    "Setup couldn't create this target's test data, so its conversations didn't run. Run it again.",
    "Setup created more test data than it can track, so this target's conversations didn't run.",
    "Setup made more tool calls than it can track, so this target's conversations didn't run.",
    "Setup ran out of time before this target's test data was ready, so its conversations didn't run. Run it again.",
    "Setup couldn't reach the MCP server, so this target's conversations didn't run. Check the server's connection, then run it again.",
    "MCPJam couldn't run setup for this target, so its conversations didn't run. Run it again later.",
  ])("cards a setup stop with its own sentence: %s", (sentence) => {
    const error = describeSwarmAttemptFailure(
      sentence,
      "prerequisites_unavailable",
      "Your provider",
    );
    expect(error).toMatchObject({
      title: "Setup stopped this target",
      oneLine: sentence,
      likelyCauses: [],
      nextSteps: [],
      rawCode: "prerequisites_unavailable",
      docsAnchor: "/troubleshooting/error-codes",
    });
    expect(JSON.stringify(error)).not.toContain("New error class");
  });
  it("keeps an unclassified runner error in the diagnostics", () => {
    const error = describeSwarmAttemptFailure(
      "Runner stopped.",
      "execution_failed",
      "Your provider",
    );
    expect(error).toMatchObject({
      title: "Couldn't complete the session",
      oneLine: "Try running the session again.",
      rawMessage: "Runner stopped.",
      rawCode: "execution_failed",
    });
  });

  it.each([
    [
      "spend_budget_reached",
      "An owner or admin must raise the organization spend budget.",
      "Ask an owner or admin to raise it.",
    ],
    [
      "ORGANIZATION_SPEND_BUDGET_REACHED",
      "Organization budget exceeded.",
      "Ask an owner or admin to raise it.",
    ],
    [
      "native_harness_trial_exhausted",
      "This organization has used its 20 free native harness turns.",
      "Switch to MCPJam Harness or ask an owner to upgrade the plan.",
    ],
  ])("gives a recovery specific to %s", (code, message, recovery) => {
    const card = describeSwarmAttemptFailure(message, code, "Your provider");

    expect(card.oneLine).toContain(recovery);
    expect(card.oneLine).not.toMatch(/try running the session again|top up/i);
    expect(card.rawMessage).toBe(message);
    expect(card.rawCode).toBe(code);
  });

  it("does not invent technical details for a missing error", () => {
    expect(
      describeSwarmAttemptFailure(null, null, "Your provider"),
    ).toMatchObject({
      title: "Couldn't complete the session",
      rawMessage: "",
    });
  });

  it("keeps the named tool visible after the runner stores the diagnosis", () => {
    const stored = humanizeSwarmAttemptError(
      "Model tried to call unavailable tool 'list_products' (provider_empty_response)",
    );
    const card = describeSwarmAttemptFailure(
      stored.message,
      stored.code,
      "Your provider",
    );

    expect(card.oneLine).toBe(
      "The model called `list_products`, which was unavailable in this step.",
    );
    expect(card.rawCode).toBe("provider_empty_response");
  });
  it("scopes unfinished-turn guidance to the view and preserves raw details", () => {
    const rawMessage =
      "Harness session synthetic-session has an unfinished turn and must be continued before accepting a new prompt.";
    const error = describeSwarmAttemptFailure(
      rawMessage,
      "session_failed",
      "Your provider",
    );

    expect(error).toMatchObject({
      title: "Unfinished turn",
      oneLine:
        "The session stopped with an unfinished turn. This view cannot resume it. Select Show details to read the error.",
      nextSteps: [],
      rawMessage,
      rawCode: "session_failed",
    });
  });
});

it.each([
  ["Daily MCPJam model limit reached.", "provider/mcpjam_limit_daily"],
  ["Available spending capacity is committed.", "provider/mcpjam_limit"],
  [
    "MCPJam model limit reached for the moment: 2 in-flight requests hold the remaining credits.",
    "provider/mcpjam_limit",
  ],
])(
  "maps MCPJam allowance refusals without provider advice: %s",
  (message, slug) => {
    const result = describeSwarmAttemptFailure(
      message,
      "user_rate_limit",
      "Anthropic",
    );
    expect(result.slug).toBe(slug);
    expect(result.nextSteps.join(" ")).not.toContain(
      "Upgrade your provider plan",
    );
  },
);

describe("describeSwarmAttemptFailure held credits", () => {
  // What the runner stores for a `holds_committed` refusal: the backend's
  // sentence under the generic code, with the refusal reason gone.
  const HELD =
    "MCPJam model limit reached for the moment: 13 in-flight request(s) hold the remaining credits and release them as they finish. Retry in a few seconds.";

  it("titles a hold as a wait, not as an empty balance", () => {
    const result = describeSwarmAttemptFailure(
      HELD,
      "user_rate_limit",
      "Anthropic",
    );
    expect(result.title).toBe("Credits temporarily held");
    expect(result.title).not.toBe(ERROR_CATALOG["provider/mcpjam_limit"].title);
    // The backend's sentence stays as the body: it says how many requests hold credits.
    expect(result.oneLine).toContain("13 in-flight request(s)");
    expect(result.rawCode).toBe("user_rate_limit");
    expect(result.rawMessage).toBe(HELD);
  });

  it("still renders like every other MCPJam limit", () => {
    const entry = ERROR_CATALOG["provider/mcpjam_limit"];
    const result = describeSwarmAttemptFailure(
      HELD,
      "user_rate_limit",
      "Anthropic",
    );
    expect(result.slug).toBe(entry.slug);
    expect(result.severity).toBe(entry.severity);
  });

  it("recognizes the sentence without a stored code", () => {
    expect(describeSwarmAttemptFailure(HELD, null, "Anthropic").title).toBe(
      "Credits temporarily held",
    );
  });

  it("reads a hold from the structured reason when the row kept it", () => {
    const result = describeSwarmAttemptFailure(
      'Backend stream error: 429 {"code":"user_rate_limit","refusalReason":"holds_committed","error":"Try again shortly."}',
      "user_rate_limit",
      "Anthropic",
    );
    expect(result.title).toBe("Credits temporarily held");
  });

  it("offers no purchase, which would be a false promise", () => {
    // The balance is not empty and nothing bought lifts a hold.
    const result = describeSwarmAttemptFailure(
      HELD,
      "user_rate_limit",
      "Anthropic",
    );
    const advice = [...result.likelyCauses, ...result.nextSteps].join(" ");
    expect(advice).not.toMatch(/upgrade|buy|top.?up|purchase|byok|api key/i);
  });

  it("keeps the top-up sentence out of the body and links the hold's own docs note", () => {
    // With `canTopUp` the backend ends a hold's details with "Top up to add
    // more credits." Nothing bought lifts a hold, so the card must not say it,
    // and its "Learn more" must not land on the buy-credits section.
    const body = `Backend stream error: 429 ${JSON.stringify({
      code: "user_rate_limit",
      error:
        "MCPJam model limit reached for the moment: 13 in-flight request(s) hold the remaining credits and release them as they finish.",
      details: "Retry in a few seconds. Top up to add more credits.",
      canTopUp: true,
      retryAfter: 15000,
    })}`;
    const result = describeSwarmAttemptFailure(
      body,
      "user_rate_limit",
      "Anthropic",
    );
    expect(result.title).toBe("Credits temporarily held");
    expect(result.oneLine).toContain("13 in-flight request(s)");
    expect(result.oneLine).toContain("Retry in a few seconds.");
    expect(result.oneLine).not.toMatch(/top.?up/i);
    expect(result.docsAnchor).toMatch(/#credits-temporarily-held$/);
    expect(result.docsAnchor).not.toBe(
      ERROR_CATALOG["provider/mcpjam_limit"].docsAnchor,
    );
  });

  it("points at a heading that exists in the docs", () => {
    const docs = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../../../../../../docs/troubleshooting/error-codes.mdx",
      ),
      "utf8",
    );
    expect(docs).toMatch(/^#{2,4} Credits temporarily held$/m);
  });

  it("leaves a locked wallet's row to its own card: the same sentence rides that code", () => {
    // `buildSpendRefusalBody` answers `wallet_locked` with the hold sentence when
    // a locked wallet and a hold coincide, and a stored row keeps that code.
    const result = describeSwarmAttemptFailure(
      HELD,
      "wallet_locked",
      "Anthropic",
    );
    expect(result.title).not.toBe("Credits temporarily held");
    expect(result.rawCode).toBe("wallet_locked");
  });

  it("still cards a spent allowance and a shortfall as running out", () => {
    const spent = describeSwarmAttemptFailure(
      "Daily MCPJam model limit reached. Use BYOK or try again tomorrow.",
      "user_rate_limit",
      "Anthropic",
    );
    expect(spent.title).toBe(
      ERROR_CATALOG["provider/mcpjam_limit_daily"].title,
    );
    const shortfall = describeSwarmAttemptFailure(
      "This request needs about 25 MCPJam credits; your organization has 23 left.",
      "user_rate_limit",
      "Anthropic",
    );
    expect(shortfall.title).toBe(
      ERROR_CATALOG["provider/mcpjam_limit_insufficient"].title,
    );
  });

  it("does not retitle a busy reservation as a hold", () => {
    const busy = describeSwarmAttemptFailure(
      "MCPJam is temporarily busy reserving spending capacity. Retry this attempt.",
      "spending_reservation_busy",
      "Anthropic",
    );
    expect(busy.title).not.toBe("Credits temporarily held");
  });

  it("keeps a stack after the busy sentence out of the one-liner", () => {
    const busy = describeSwarmAttemptFailure(
      "MCPJam is temporarily busy reserving spending capacity.\n    at reserveSpend (convex/spending.ts:42:7)\n    at runAttempt (convex/swarm.ts:310:12)",
      "execution_failed",
      "Anthropic",
    );
    expect(busy.oneLine).toBe(
      "MCPJam is temporarily busy reserving spending capacity. Retry this attempt.",
    );
    expect(busy.oneLine).not.toMatch(/reserveSpend|convex\//);
  });
});

describe("describeSwarmAttemptFailure provider_not_allowlisted", () => {
  const backendBody = JSON.stringify({
    ok: false,
    code: "provider_not_allowlisted",
    error:
      'The "openai" provider is not enabled on MCPJam\'s AI Gateway provider allowlist, so MCPJam cannot serve this model right now.',
    statusCode: 403,
    isRetryable: false,
    details:
      "Your team has restricted access to this provider. Update your Provider Allowlist settings to enable it.",
  });

  it("cards the gateway refusal from the envelope code, with no API-key remedy", () => {
    const result = describeSwarmAttemptFailure(
      `Backend stream error: 403 ${backendBody}`,
      null,
      "OpenAI",
    );

    expect(result.slug).toBe("provider/not_allowlisted");
    expect(result.title).toBe("Model provider not enabled on MCPJam");
    expect(result.oneLine).toContain('The "openai" provider is not enabled');
    expect(result.rawCode).toBe("provider_not_allowlisted");
    expect(result.nextSteps.join(" ")).not.toMatch(
      /(check|update|verify) (your|the) (api )?key/i,
    );
    expect(result.slug).not.toBe(ERROR_CATALOG["provider/auth_error"].slug);
  });

  it("keeps the provider-naming headline without the gateway's upstream instruction", () => {
    const result = describeSwarmAttemptFailure(
      `Backend stream error: 403 ${backendBody}`,
      "provider_not_allowlisted",
      "OpenAI",
    );

    expect(result.oneLine).toBe(
      "The \"openai\" provider is not enabled on MCPJam's AI Gateway provider allowlist, so MCPJam cannot serve this model right now. Retrying or changing your API key won't help.",
    );
    expect(result.oneLine).not.toMatch(/Update your Provider Allowlist settings/i);
    expect(result.oneLine).not.toMatch(/Your team has restricted access/i);
  });

  it("strips the upstream instruction from a row stored with it folded in", () => {
    const result = describeSwarmAttemptFailure(
      'The "openai" provider is not enabled on MCPJam\'s AI Gateway provider allowlist. Your team has restricted access to this provider. Update your Provider Allowlist settings to enable it.',
      "provider_not_allowlisted",
      "OpenAI",
    );

    expect(result.oneLine).toBe(
      "The \"openai\" provider is not enabled on MCPJam's AI Gateway provider allowlist. Retrying or changing your API key won't help.",
    );
  });

  it("cards it from the attempt row's stored code too", () => {
    const result = describeSwarmAttemptFailure(
      "The provider is not enabled on MCPJam's gateway.",
      "provider_not_allowlisted",
      "OpenAI",
    );

    expect(result.slug).toBe("provider/not_allowlisted");
    expect(result.oneLine).toBe(
      "The provider is not enabled on MCPJam's gateway. Retrying or changing your API key won't help.",
    );
  });
});

describe("describeSwarmAttemptFailure context_length_exceeded", () => {
  const sentence =
    "This chat is too long for the model's context window. Reset the chat, have the tool return less, or choose a model with a larger context window.";

  it.each([
    ["its stored code", "context_length_exceeded"],
    ["its sentence alone", null],
  ] as const)("cards a chat too long for the model from %s", (_how, code) => {
    const result = describeSwarmAttemptFailure(sentence, code, "Anthropic");

    expect(result.slug).toBe("provider/context_length_exceeded");
    expect(result.title).toBe("Chat too long for this model");
    expect(result.nextSteps).toContain(
      "Choose a model with a larger context window.",
    );
  });
});

describe("describeSwarmAttemptFailure organization AI-key refusals", () => {
  it("cards org_keys_required as configuration, never a credential or credit failure", () => {
    const error = describeSwarmAttemptFailure(
      "This organization requires its own provider keys for AI features.",
      "org_keys_required",
      "Anthropic",
    );
    expect(error).toMatchObject({
      slug: "swarm/ai_refused",
      title: "Organization provider required",
      severity: "warning",
      rawCode: "org_keys_required",
      nextSteps: ["Choose a model from an organization provider."],
    });
    expect(error.oneLine).not.toMatch(/credit|top up/i);
  });

  it("reads the code out of the raw message when the row has none", () => {
    expect(
      describeSwarmAttemptFailure(
        "provider_auth_failed: 401 from the provider",
        null,
        "OpenAI",
      ),
    ).toMatchObject({
      slug: "swarm/ai_refused",
      rawCode: "provider_auth_failed",
      nextSteps: [
        "Ask an organization admin to update the provider's API key.",
      ],
    });
  });

  it("keeps the row's own code when the message only mentions a refusal", () => {
    expect(
      describeSwarmAttemptFailure(
        "Rate limited while retrying after org_keys_required",
        "rate_limited",
        "Anthropic",
      ).slug,
    ).not.toBe("swarm/ai_refused");
  });

  it("does not blame the AI provider for a throttled server sign-in", () => {
    const stored =
      'The authorization server for "Asana" rejected MCPJam\'s access request (HTTP 429). Check the server\'s auth settings.';
    const card = describeSwarmAttemptFailure(
      stored,
      "xaa_authorization_rejected",
      "Your provider",
    );

    expect(card.oneLine).toBe(stored);
    expect(card.oneLine).not.toMatch(/rate-limited this key|switch models/i);
    expect(card.slug).toBe("swarm/attempt_failed");
    // Nothing on the card is the provider-quota entry's.
    expect([...card.likelyCauses, ...card.nextSteps].join(" ")).not.toMatch(
      /provider|plan|quota|rate limit/i,
    );
    expect(card.nextSteps).toContain("Check the server's auth settings.");
    expect(card.docsAnchor).not.toBe(ERROR_CATALOG["provider/quota"].docsAnchor);
  });

  it("offers another run for a transient refusal", () => {
    expect(
      describeSwarmAttemptFailure("busy", "provider_unavailable", "OpenAI"),
    ).toMatchObject({
      severity: "info",
      nextSteps: ["Run the session again in a moment."],
    });
  });
});

describe("describeSwarmAttemptFailure declined card", () => {
  // What the runner stores after a declined card paused auto-reload: the
  // backend's sentence under the generic code, with the refusal reason gone.
  const DECLINED =
    "Your card was declined, so auto-reload is paused and this organization is out of MCPJam credits.";

  it("names the card instead of an empty balance or a hold", () => {
    const result = describeSwarmAttemptFailure(
      DECLINED,
      "user_rate_limit",
      "Anthropic",
    );
    expect(result.title).toBe("Update your declined card");
    expect(result.oneLine).toMatch(/update your payment method/i);
    expect(result.slug).toBe(ERROR_CATALOG["provider/mcpjam_limit"].slug);
    expect(result.rawMessage).toBe(DECLINED);
  });

  it("reads the structured reason over a held-credits sentence", () => {
    const result = describeSwarmAttemptFailure(
      'Backend stream error: 429 {"code":"user_rate_limit","refusalReason":"auto_topup_declined","error":"MCPJam model limit reached for the moment: 2 in-flight request(s) hold the remaining credits."}',
      "user_rate_limit",
      "Anthropic",
    );
    expect(result.title).toBe("Update your declined card");
  });
});

describe("describeSwarmAttemptFailure MCP queue wait", () => {
  it("names MCPJam's queue, not a provider or credit limit", () => {
    const stored = humanizeSwarmAttemptError(
      'Failed to connect to MCP server "srv_1" using Streamable HTTP. Streamable HTTP error: Version negotiation probe failed: The request was not sent because the MCP server wait exceeded the request budget.',
    );
    const result = describeSwarmAttemptFailure(
      stored.message,
      stored.code,
      "OpenAI",
      0,
    );
    expect(result.slug).toBe("swarm/attempt_failed");
    expect(result.title).toContain("This conversation couldn’t start");
    expect(result.rawMessage).toContain("Version negotiation probe failed");
    expect(result.oneLine).toContain("The connection check timed out");
    expect(result.title).toContain("Run fewer goals at once");
    expect(result.oneLine).not.toMatch(/srv_1/);
  });

  it("does not imply a conversation never started for a later request", () => {
    const result = describeSwarmAttemptFailure(
      null,
      "mcp_queue_wait_exhausted",
      "OpenAI",
      3,
    );
    expect(result.title).toContain("This conversation stopped early");
    expect(result.oneLine).toContain("A request timed out");
  });
});
