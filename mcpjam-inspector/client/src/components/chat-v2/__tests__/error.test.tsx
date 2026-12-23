import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ErrorBox } from "../error";
import { FAILED_TOOL_EMPTY_STEP } from "@/shared/empty-step";
import { formatErrorMessage } from "../shared/chat-helpers";
import { useMCPJamLimitDialogStore } from "@/stores/mcpjam-limit-dialog-store";
import {
  AUTO_TOPUP_DECLINED_CODE,
  AUTO_TOPUP_DECLINED_MESSAGE,
} from "@/lib/mcpjam-limit";
import { useModelPickerIntentStore } from "@/stores/model-picker-intent-store";

const billingAction = vi.hoisted(() => vi.fn());
vi.mock("@/lib/billing-error-telemetry", () => ({
  trackBillingErrorAction: billingAction,
}));

beforeEach(() => {
  billingAction.mockReset();
  useMCPJamLimitDialogStore.setState({
    authStatus: "loading",
    hasPendingLimit: false,
    outOfCreditsHit: false,
    outOfCreditsOrganizationId: null,
    isOpen: false,
    intent: null,
    organizationId: null,
    pendingInput: null,
  });
});

it("shows a non-retryable error in ErrorBox after a tool fails without an answer", () => {
  const formatted = formatErrorMessage(new Error(FAILED_TOOL_EMPTY_STEP));
  if (!formatted) throw new Error("Expected a formatted chat error");
  expect(formatted.code).toBe("tool_failed_no_answer");
  const onRetry = vi.fn();
  render(<ErrorBox {...formatted} onRetry={onRetry} />);
  expect(screen.getByText(/The tool call failed and the model returned no answer/)).toBeInTheDocument();
  expect(screen.queryByText(/Backend step returned/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
});

describe("ErrorBox hosted ChatGPT refusal", () => {
  it("shows how to use ChatGPT web locally without offering a hosted retry", () => {
    const message =
      "ChatGPT web is unavailable in hosted MCPJam. To use it, run npx @mcpjam/inspector@latest on your computer.";
    const formatted = formatErrorMessage(
      new Error(
        JSON.stringify({
          code: "FEATURE_NOT_SUPPORTED",
          message,
          details: { reason: "HARNESS_UNAVAILABLE", kind: "surface-unsupported" },
        }),
      ),
    );
    if (!formatted) throw new Error("Expected a formatted chat error");

    render(
      <ErrorBox
        {...formatted}
        errorDetails={formatted.details}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByText(message)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Retry" }),
    ).not.toBeInTheDocument();
  });
});

describe("ErrorBox daily-limit handling", () => {
  it("shows a BYOK balance error without retry or MCPJam credit prompts", () => {
    const message =
      "Your Anthropic API account has insufficient credits. Add credits in Anthropic or use another API key.";
    render(
      <ErrorBox message={message} code="provider_error" isRetryable={false}
        onRetry={vi.fn()} onResetChat={vi.fn()} />,
    );
    expect(screen.getByText(message, { exact: false })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /retry/i }))
      .not.toBeInTheDocument();
    expect(screen.queryByText(/buy.*credits|MCPJam credits/i))
      .not.toBeInTheDocument();
    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(false);
  });

  const guestLimitProps = {
    message:
      "Add your own API key in Settings > LLM Providers to keep chatting now, or try again tomorrow.",
    code: "user_rate_limit",
    onResetChat: vi.fn(),
  };

  it("renders nothing for guest limit errors after the request layer opens the modal", () => {
    const { container } = render(<ErrorBox {...guestLimitProps} />);

    expect(container).toBeEmptyDOMElement();
    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(false);
    expect(
      screen.queryByText(/Daily MCPJam model limit reached/i)
    ).not.toBeInTheDocument();
  });

  it("renders nothing for signed-in users hitting the same limit (modal takes over)", () => {
    const { container } = render(<ErrorBox {...guestLimitProps} />);

    expect(container).toBeEmptyDOMElement();
    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(false);
  });

  it("renders nothing for signed-in user_rate_limit (modal takes over)", () => {
    const { container } = render(
      <ErrorBox
        message="Daily MCPJam model limit reached."
        code="user_rate_limit"
        limitKind="total"
        onResetChat={vi.fn()}
      />
    );

    expect(container).toBeEmptyDOMElement();
  });

  it("still renders the concurrency-throttle banner inline", () => {
    render(
      <ErrorBox
        message="Another credit-funded chat is finishing."
        code="user_rate_limit"
        limitKind="concurrency"
        retryAfterMs={3000}
        onResetChat={vi.fn()}
      />
    );

    expect(
      screen.getByText(/Another credit-funded chat is finishing/i)
    ).toBeInTheDocument();
  });

  it("renders the inline banner unchanged for non-rate-limit errors", () => {
    render(
      <ErrorBox
        message="Something exploded"
        code="provider_error"
        onResetChat={vi.fn()}
      />
    );

    expect(screen.getByText(/Something exploded/i)).toBeInTheDocument();
    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(false);
  });

  it("still renders the wallet-locked banner when walletLocked is set", () => {
    render(<ErrorBox message="Locked" walletLocked onResetChat={vi.fn()} />);

    expect(screen.getByText(/Account under review/i)).toBeInTheDocument();
  });
});

describe("ErrorBox provider_not_allowlisted", () => {
  const message =
    'The "openai" provider is not enabled on MCPJam\'s AI Gateway provider allowlist, so MCPJam cannot serve this model right now.';

  it("explains the hosted gateway refusal without a retry or an API-key fix", () => {
    const onRetry = vi.fn();
    render(
      <ErrorBox
        message={message}
        code="provider_not_allowlisted"
        statusCode={403}
        isRetryable={false}
        isMCPJamPlatformError
        onRetry={onRetry}
        onResetChat={vi.fn()}
      />
    );

    const banner = screen.getByTestId("chat-error-provider-not-allowlisted");
    expect(banner).toHaveTextContent("Model provider not enabled on MCPJam");
    expect(banner).toHaveTextContent('The "openai" provider is not enabled');
    expect(banner).toHaveTextContent(
      "Retrying or changing your API key won't help."
    );
    expect(banner).toHaveTextContent(
      "Choose a model from a different provider."
    );
    expect(banner).toHaveTextContent(/BYOK/);
    expect(banner).not.toHaveTextContent(/check your api key/i);
    expect(banner).not.toHaveTextContent(/temporary issue/i);
    expect(
      screen.queryByRole("button", { name: /retry/i })
    ).not.toBeInTheDocument();
  });

  it("opens the model picker's provider tab for the user's own key", () => {
    const release = useModelPickerIntentStore
      .getState()
      .registerProvidersTabResponder();
    const before = useModelPickerIntentStore.getState().openProvidersTabNonce;
    render(<ErrorBox message={message} code="provider_not_allowlisted" />);

    fireEvent.click(
      screen.getByRole("button", { name: "Use your own provider key" })
    );

    expect(useModelPickerIntentStore.getState().openProvidersTabNonce).toBe(
      before + 1
    );
    release();
  });

  it("offers no provider-key button when no model picker can open", () => {
    // e.g. a hosted study chat in minimal mode, which mounts no picker.
    useModelPickerIntentStore.setState({ providersTabResponderCount: 0 });
    render(<ErrorBox message={message} code="provider_not_allowlisted" />);

    expect(
      screen.getByTestId("chat-error-provider-not-allowlisted")
    ).toHaveTextContent(/BYOK/);
    expect(
      screen.queryByRole("button", { name: "Use your own provider key" })
    ).not.toBeInTheDocument();
  });

  it("falls back to the catalog sentence when the message is blank", () => {
    render(<ErrorBox message="" code="provider_not_allowlisted" />);

    expect(
      screen.getByTestId("chat-error-provider-not-allowlisted")
    ).toHaveTextContent("Retrying or changing your API key won't help.");
  });
});

describe("ErrorBox context_length_exceeded", () => {
  const message =
    "This chat is too long for the model's context window. Reset the chat, have the tool return less, or choose a model with a larger context window.";
  const details = JSON.stringify({
    error: {
      message: "Provider returned error",
      metadata: {
        raw: '{"error":{"message":"prompt is too long: 596303 tokens > 200000 maximum"}}',
      },
    },
  });

  it("says the chat is too long, by how much, and what to do", () => {
    render(
      <ErrorBox
        message={message}
        errorDetails={details}
        code="context_length_exceeded"
        statusCode={400}
        isRetryable={false}
        onRetry={vi.fn()}
        onResetChat={vi.fn()}
      />,
    );

    const banner = screen.getByTestId("chat-error-context-length-exceeded");
    expect(banner).toHaveTextContent("Chat too long for this model");
    expect(banner).toHaveTextContent(
      "This chat has 596,303 tokens, and the model accepts up to 200,000.",
    );
    expect(banner).toHaveTextContent("Reset the chat and ask again.");
    expect(banner).toHaveTextContent(
      "Have the tool return less, or a link instead of file contents.",
    );
    expect(banner).toHaveTextContent(
      "Choose a model with a larger context window.",
    );
    expect(banner).not.toHaveTextContent(/an error occurred/i);
    expect(
      screen.queryByRole("button", { name: /retry/i }),
    ).not.toBeInTheDocument();
  });

  it("resets the chat", () => {
    const onResetChat = vi.fn();
    render(
      <ErrorBox
        message={message}
        code="context_length_exceeded"
        onResetChat={onResetChat}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Reset chat" }));

    expect(onResetChat).toHaveBeenCalledTimes(1);
  });

  it("opens the chat's model picker to choose another model", () => {
    const release = useModelPickerIntentStore
      .getState()
      .registerProvidersTabResponder();
    const before = useModelPickerIntentStore.getState().openModelPickerNonce;
    render(<ErrorBox message={message} code="context_length_exceeded" />);

    fireEvent.click(
      screen.getByRole("button", { name: "Choose another model" }),
    );

    expect(useModelPickerIntentStore.getState().openModelPickerNonce).toBe(
      before + 1,
    );
    release();
  });

  it("offers no model button when no model picker can open", () => {
    useModelPickerIntentStore.setState({ providersTabResponderCount: 0 });
    render(<ErrorBox message={message} code="context_length_exceeded" />);

    expect(
      screen.queryByRole("button", { name: "Choose another model" }),
    ).not.toBeInTheDocument();
  });

  it("keeps the provider's body under More details", () => {
    render(
      <ErrorBox
        message={message}
        errorDetails={details}
        code="context_length_exceeded"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /more details/i }));

    expect(
      screen.getByTestId("chat-error-context-length-exceeded"),
    ).toHaveTextContent("Provider returned error");
  });
});

describe("ErrorBox organization AI-key refusals", () => {
  beforeEach(() => {
    useModelPickerIntentStore.setState({ providersTabResponderCount: 0 });
  });

  it("offers an admin Manage AI providers and never a top-up or retry", () => {
    const onManageOrgProviders = vi.fn();
    render(
      <ErrorBox
        message="This organization requires its own provider keys."
        code="org_keys_required"
        isRetryable={false}
        canTopUp
        onTopUp={vi.fn()}
        onRetry={vi.fn()}
        onManageOrgProviders={onManageOrgProviders}
      />,
    );

    expect(screen.getByTestId("chat-error-org-keys")).toHaveAttribute(
      "data-refusal-code",
      "org_keys_required",
    );
    expect(
      screen.getByText("Organization provider required"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Manage AI providers" }));
    expect(onManageOrgProviders).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: /credits|retry/i })).toBeNull();
  });

  it("uses the private install's explicit repair and leaves ordinary platform errors alone", () => {
    const failure = { code: "mcpjam_config_error", error: "Shared models unavailable." };
    const hosted = formatErrorMessage(failure)!;
    expect(hosted.code).toBe("mcpjam_config_error");
    const repair = formatErrorMessage({ ...failure, remediation: "choose_org_model" })!;
    const manage = vi.fn();
    const { rerender } = render(<ErrorBox {...repair} onManageOrgProviders={manage} />);
    fireEvent.click(screen.getByRole("button", { name: "Manage AI providers" }));
    expect(manage).toHaveBeenCalledOnce();
    rerender(<ErrorBox {...repair} onRetry={vi.fn()} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/ask an organization admin/i);
    expect(screen.queryByRole("button", { name: /Manage AI providers|retry/i })).toBeNull();
  });

  it("opens organization provider settings when the streaming provider rejects its key", () => {
    const manageProviders = vi.fn();
    render(
      <ErrorBox
        message="The organization's provider API key was rejected."
        code="provider_auth_error"
        statusCode={401}
        onManageOrgProviders={manageProviders}
        onRetry={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Manage AI providers" }));
    expect(manageProviders).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
  });

  it.each(["provider_auth_failed", "provider_auth_error"])(
    "tells a member to ask an organization admin for %s",
    (code) => {
      render(<ErrorBox message="refused" code={code} onResetChat={vi.fn()} />);

      expect(screen.getByText(/ask an organization admin/i)).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Manage AI providers" }),
      ).toBeNull();
      expect(screen.getByRole("button", { name: "Reset chat" })).toBeInTheDocument();
    },
  );

  it("keeps an unrelated authentication error out of organization settings", () => {
    render(
      <ErrorBox
        message="Sign in again."
        code="auth_error"
        statusCode={401}
        onManageOrgProviders={vi.fn()}
      />,
    );
    expect(screen.getByText(/Sign in again/)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Manage AI providers" }),
    ).toBeNull();
  });

  it("reads the code from the details envelope (credential_missing from /stream/org)", () => {
    render(
      <ErrorBox
        message="refused"
        errorDetails={JSON.stringify({ code: "credential_missing" })}
      />,
    );

    expect(screen.getByTestId("chat-error-org-keys")).toHaveAttribute(
      "data-refusal-code",
      "credential_missing",
    );
    expect(screen.getByText(/ask an organization admin/i)).toBeInTheDocument();
  });

  it("opens the model picker to choose an organization model when one is mounted", () => {
    const unregister = useModelPickerIntentStore
      .getState()
      .registerProvidersTabResponder();
    const before = useModelPickerIntentStore.getState().openProvidersTabNonce;
    render(<ErrorBox message="refused" code="org_keys_required" />);

    fireEvent.click(
      screen.getByRole("button", { name: "Choose an organization model" }),
    );
    expect(useModelPickerIntentStore.getState().openProvidersTabNonce).toBe(
      before + 1,
    );
    unregister();
  });

  it("shows Ask MCPJam's org_runtime_unsupported with no model to choose and no retry", () => {
    const unregister = useModelPickerIntentStore
      .getState()
      .registerProvidersTabResponder();
    render(
      <ErrorBox
        message="Ask MCPJam can't run on this organization's providers yet."
        code="org_runtime_unsupported"
        isRetryable={false}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByTestId("chat-error-org-keys")).toHaveAttribute(
      "data-refusal-code",
      "org_runtime_unsupported",
    );
    expect(
      screen.getByText("Unavailable with organization keys"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Choose an organization model" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
    // Nothing to ask an admin for: the feature itself can't run.
    expect(screen.queryByText(/ask an organization admin/i)).toBeNull();
    unregister();
  });

  it("lets the actions wrap under the text instead of squeezing it", () => {
    render(
      <ErrorBox
        message="refused"
        code="org_keys_required"
        onManageOrgProviders={vi.fn()}
        onResetChat={vi.fn()}
      />,
    );

    // A narrow pane wraps the action row onto its own line; a fixed-width
    // row would leave the text one word wide.
    expect(screen.getByTestId("chat-error-org-keys-layout")).toHaveClass(
      "flex-wrap",
    );
    expect(screen.getByTestId("chat-error-org-keys-actions")).not.toHaveClass(
      "flex-shrink-0",
    );
  });

  it("offers a retry only for the transient refusals", () => {
    const onRetry = vi.fn();
    render(
      <ErrorBox message="busy" code="provider_unavailable" onRetry={onRetry} />,
    );

    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});


describe("ErrorBox free-tier model refusal", () => {
  it("opens plan and organization-provider actions without personal BYOK or retry", () => {
    const onTopUp = vi.fn();
    const onManageOrgProviders = vi.fn();
    render(
      <ErrorBox
        message="Restricted"
        code="free_tier_model_restricted"
        canTopUp
        onTopUp={onTopUp}
        creditActionLabel="Compare plans"
        onManageOrgProviders={onManageOrgProviders}
        onRetry={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Upgrade to Pro" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Use own API key" }),
    );
    expect(onTopUp).toHaveBeenCalledOnce();
    expect(onManageOrgProviders).toHaveBeenCalledOnce();
    expect(screen.getAllByRole("button")).toHaveLength(2);
    expect(
      screen.queryByRole("button", { name: /retry|reset chat/i }),
    ).not.toBeInTheDocument();
  });

  it("reads the refusal code from details and shows member LimitNotice actions", () => {
    render(
      <ErrorBox
        message="Restricted"
        errorDetails={JSON.stringify({ code: "free_tier_model_restricted" })}
        limitViewerContext={{ plan: "free", role: "member", activity: "playground" }}
      />,
    );
    expect(screen.getByTestId("limit-notice-inline")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Request upgrade" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Use own API key" }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(2);
  });
});

it("omits destructive reset on free-tier model refusal and uses LimitNotice", () => {
  const reset = vi.fn();
  render(<ErrorBox message="Restricted" code="free_tier_model_restricted" canTopUp onResetChat={reset} />);
  expect(screen.getByTestId("limit-notice-inline")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Reset chat" })).not.toBeInTheDocument();
  expect(screen.getAllByRole("button").length).toBeLessThanOrEqual(2);
});

describe("ErrorBox declined card", () => {
  it("names the card and offers no retry or credits dialog", () => {
    render(
      <ErrorBox
        message={AUTO_TOPUP_DECLINED_MESSAGE}
        code={AUTO_TOPUP_DECLINED_CODE}
        isRetryable={false}
        onRetry={vi.fn()}
        onResetChat={vi.fn()}
      />,
    );
    expect(screen.getByText("Auto-reload is paused")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Update card" })).toBeInTheDocument();
    expect(
      screen.getByText(/Your organization's card was declined/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(false);
  });
});


describe("ErrorBox spend budget", () => {
  const budgetUrl = "https://app.mcpjam.com/organizations/org_paid/budget";
  const memberRefusal = (recovery?: Record<string, unknown>) =>
    JSON.stringify({
      ok: false,
      code: "spend_budget_reached",
      limitKind: "total",
      error: "This organization's spend budget is reached.",
      refusalReason: "budget_reached",
      ...(recovery ? { recovery } : {}),
    });
  const renderFormatted = (error: string) => {
    const formatted = formatErrorMessage(error)!;
    render(
      <ErrorBox
        message={formatted.message}
        errorDetails={formatted.details}
        code={formatted.code}
        recovery={formatted.recovery}
        isRetryable={formatted.isRetryable}
      />,
    );
  };

  it("shows a member the refusal's raise-budget step with its link", () => {
    renderFormatted(
      memberRefusal({
        version: 1,
        reason: "budget_reached",
        action: "raise_budget",
        actor: "owner_or_admin",
        url: budgetUrl,
      }),
    );
    expect(
      screen.getByText("Organization spend limit reached"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /Only an organization owner or admin can raise the spend budget\. Send them this link:/,
      ),
    ).toBeInTheDocument();
    const link = screen.getByRole("link", { name: budgetUrl });
    expect(link).toHaveAttribute("href", budgetUrl);
    // Opening in place would navigate away from the conversation.
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("shows only the refusal's own sentence when it has no recovery", () => {
    renderFormatted(memberRefusal());
    expect(
      screen.getByText("This organization's spend budget is reached."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});

describe("ErrorBox billing banner actions", () => {
  const actions = () => billingAction.mock.calls.map(([input]) => input.action);

  it("reports what the person picks on the free allowance banner", () => {
    const onTopUp = vi.fn();
    render(
      <ErrorBox message="Unavailable" code="platform_free_budget_exhausted" canTopUp
        onTopUp={onTopUp} creditActionLabel="Compare plans" creditAction="upgrade" />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Use your own API key" }));
    fireEvent.click(screen.getByRole("button", { name: "Compare plans" }));

    expect(billingAction).toHaveBeenCalledWith({
      errorCode: "platform_free_budget_exhausted",
      action: "use_own_key",
      activity: "chat",
    });
    expect(actions()).toEqual(["use_own_key", "upgrade"]);
    expect(onTopUp).toHaveBeenCalledOnce();
  });

  it("calls the credit button buying credits unless told otherwise", () => {
    render(<ErrorBox message="Unavailable" code="platform_free_budget_exhausted" canTopUp onTopUp={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Buy credits to keep chatting" }));
    expect(actions()).toEqual(["buy_credits"]);
  });

  it("reports the free-tier banner's plan and provider buttons", () => {
    render(
      <ErrorBox message="Restricted" code="free_tier_model_restricted" canTopUp
        onTopUp={vi.fn()} onManageOrgProviders={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Upgrade to Pro" }));
    fireEvent.click(screen.getByRole("button", { name: "Use own API key" }));

    expect(billingAction).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: "free_tier_model_restricted" }),
    );
    expect(actions()).toEqual(["upgrade", "use_own_key"]);
  });

  it("reports a member's free-tier plan button as a request to the owners", () => {
    render(
      <ErrorBox message="Restricted" code="free_tier_model_restricted" canTopUp
        onTopUp={vi.fn()} creditAction="request_owner" />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Request upgrade" }));
    expect(actions()).toEqual(["request_owner"]);
  });

  it("sends no billing_error_action for banner clicks in a User Testing scenario session", () => {
    const onTopUp = vi.fn();
    const onManageOrgProviders = vi.fn();
    const { rerender } = render(
      <ErrorBox
        message="Unavailable"
        code="platform_free_budget_exhausted"
        canTopUp
        onTopUp={onTopUp}
        creditActionLabel="Compare plans"
        creditAction="upgrade"
        isScenarioSession
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Use your own API key" }));
    fireEvent.click(screen.getByRole("button", { name: "Compare plans" }));

    rerender(
      <ErrorBox
        message="Restricted"
        code="free_tier_model_restricted"
        canTopUp
        onTopUp={onTopUp}
        onManageOrgProviders={onManageOrgProviders}
        isScenarioSession
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Upgrade to Pro" }));
    fireEvent.click(screen.getByRole("button", { name: "Use own API key" }));

    expect(billingAction).not.toHaveBeenCalled();
    expect(onTopUp).toHaveBeenCalledTimes(2);
    expect(onManageOrgProviders).toHaveBeenCalledOnce();
  });
});

describe("ErrorBox web client sign-in", () => {
  it("offers Sign in and send after the site signed this computer out", () => {
    const onSignInAndSend = vi.fn();
    render(
      <ErrorBox
        message="Claude web needs sign-in. claude.ai showed its sign-in page. Sign in again, then send again."
        onSignInAndSend={onSignInAndSend}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Sign in and send" }));
    expect(onSignInAndSend).toHaveBeenCalledOnce();
  });
});

describe("ErrorBox LimitNotice live wiring", () => {
  it("renders role-aware LimitNotice CTAs for spend cap without reading Out of MCPJam credits", () => {
    const { rerender } = render(
      <ErrorBox
        message="Organization spend limit reached."
        code="ORGANIZATION_SPEND_BUDGET_REACHED"
        organizationId="org_123"
        limitViewerContext={{ plan: "enterprise", role: "owner", activity: "playground" }}
        onResetChat={vi.fn()}
      />,
    );
    expect(screen.getByText("Organization spend limit reached")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Contact support" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Use own API key" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reset chat" })).not.toBeInTheDocument();

    rerender(
      <ErrorBox
        message="Organization spend limit reached."
        code="ORGANIZATION_SPEND_BUDGET_REACHED"
        organizationId="org_123"
        limitViewerContext={{ plan: "free", role: "member", activity: "playground" }}
        onResetChat={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Ask to update" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/asking to update emails whoever manages billing/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Use own API key" }),
    ).toBeInTheDocument();
  });

  it("renders single-line countdown retry on mcpjam_rate_limit with no credit upsell", () => {
    render(
      <ErrorBox
        message="Too many requests. Try again in 45s."
        code="mcpjam_rate_limit"
        retryAfterMs={45_000}
        onRetry={vi.fn()}
        onResetChat={vi.fn()}
      />,
    );
    expect(
      screen.getByText("MCPJam's model capacity is busy right now"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Try again in 45s\. Your credits weren't charged\./i),
    ).toBeInTheDocument();
    const retryBtn = screen.getByRole("button", { name: /Try again in/i });
    expect(retryBtn).toBeDisabled();
    expect(screen.queryByRole("button", { name: /Buy credits|Upgrade/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reset chat" })).not.toBeInTheDocument();
  });

  it("renders non-repeating owner and member copy for free_tier_model_restricted", () => {
    const { rerender } = render(
      <ErrorBox
        message="Restricted"
        code="free_tier_model_restricted"
        canTopUp
        onTopUp={vi.fn()}
        onManageOrgProviders={vi.fn()}
        limitViewerContext={{ plan: "free", role: "owner", activity: "playground" }}
      />,
    );
    expect(
      screen.getByText(
        "Upgrade to Pro to use it with MCPJam credits, or use your own API key.",
      ),
    ).toBeInTheDocument();

    rerender(
      <ErrorBox
        message="Restricted"
        code="free_tier_model_restricted"
        canTopUp
        onTopUp={vi.fn()}
        onManageOrgProviders={vi.fn()}
        creditAction="request_owner"
        limitViewerContext={{ plan: "free", role: "member", activity: "playground" }}
      />,
    );
    expect(
      screen.getByText(
        "Use your own API key, or request an upgrade. We'll email whoever manages billing.",
      ),
    ).toBeInTheDocument();
  });

  it("identifies whose server failed on generic 500 errors", () => {
    const { rerender } = render(
      <ErrorBox
        message="Internal Server Error"
        statusCode={500}
        isMCPJamPlatformError={true}
        onRetry={vi.fn()}
      />,
    );
    expect(
      screen.getByText(
        "MCPJam's server ran into an error. Try sending your message again.",
      ),
    ).toBeInTheDocument();

    rerender(
      <ErrorBox
        message="OpenAI upstream error"
        statusCode={500}
        isMCPJamPlatformError={false}
        onRetry={vi.fn()}
      />,
    );
    expect(
      screen.getByText(
        "The model provider's server ran into an error. Try sending your message again, or switch to another model.",
      ),
    ).toBeInTheDocument();

    rerender(
      <ErrorBox
        message="Internal Server Error"
        statusCode={500}
        isMCPJamPlatformError={false}
        onRetry={vi.fn()}
      />,
    );
    expect(
      screen.getByText(
        "MCPJam's server ran into an error. Try sending your message again.",
      ),
    ).toBeInTheDocument();

    rerender(
      <ErrorBox
        message="MCP server disconnected"
        statusCode={500}
        onRetry={vi.fn()}
      />,
    );
    expect(
      screen.getByText(
        "Your MCP server ran into an error before a response came back. Check that your server is running and try sending your message again.",
      ),
    ).toBeInTheDocument();
  });
});
