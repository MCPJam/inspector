import { fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LimitRefusal } from "@/shared/limit-refusal";
import { CooldownRetryButton } from "../CooldownRetryButton";
import { LimitNotice, showLimitToast } from "../LimitNotice";
import { pageStore } from "@/test/page-stores";
import { modelPickerIntentStore } from "@/stores/model-picker-intent-store";
import { resolveOwnerLimitRequestKind, useLimitNoticeActionHandler } from "../use-limit-notice-actions";
import { toast } from "@/lib/toast";

vi.mock("@/lib/toast", () => ({
  toast: {
    warning: vi.fn(() => "toast-1"),
    error: vi.fn(() => "toast-2"),
    dismiss: vi.fn(),
  },
}));

it("opens the provider picker only on the page with the limit notice", () => {
  const other = modelPickerIntentStore.instanceFor({});
  const { result } = renderHook(() => useLimitNoticeActionHandler({}));

  result.current({ action: "use_byok", label: "Use your own provider key" });

  expect(pageStore(modelPickerIntentStore).getState().openProvidersTabNonce).toBe(1);
  expect(other.getState().openProvidersTabNonce).toBe(0);
});

describe("CooldownRetryButton", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders enabled immediately when retryAfterMs is 0 even after clock idleness", () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 120_000);
    const onRetry = vi.fn();

    render(<CooldownRetryButton retryAfterMs={0} onRetry={onRetry} />);

    const btn = screen.getByRole("button", { name: "Try again" });
    expect(btn).toBeEnabled();
    fireEvent.click(btn);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("showLimitToast", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("renders a disabled CooldownRetryButton for rate-limit toasts during cooldown", () => {
    const onAction = vi.fn();
    const rateLimit: LimitRefusal = {
      version: 2,
      code: "generation_rate_limited",
      category: "rate_limit",
      title: "Too many generation requests",
      summary: "Try again in 1m.",
      facts: { retryAfterMs: 60_000 },
      recovery: {
        version: 2,
        primaryAction: "retry_after_wait",
        actor: "time",
      },
    };

    showLimitToast(
      rateLimit,
      { plan: "pro", role: "owner", activity: "evaluate" },
      onAction,
    );

    const warningMock = vi.mocked(toast.warning);
    expect(warningMock).toHaveBeenCalledTimes(1);
    const options = warningMock.mock.calls[0]?.[1] as {
      description?: React.ReactNode;
    };
    render(<>{options?.description}</>);

    const btn = screen.getByRole("button", { name: /Try again in/i });
    expect(btn).toBeDisabled();
    fireEvent.click(btn);
    expect(onAction).not.toHaveBeenCalled();
    expect(toast.dismiss).not.toHaveBeenCalled();
  });
});

describe("LimitNotice ask_owner confirmation", () => {
  const declinedCardRefusal: LimitRefusal = {
    version: 2,
    code: "auto_topup_declined",
    category: "credits",
    title: "Auto-reload is paused",
    summary: "Your organization's card was declined.",
    recovery: {
      version: 2,
      primaryAction: "update_card",
      actor: "owner_or_admin",
    },
  };

  it("only shows Request sent when onAction resolves to true", async () => {
    const onAction = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(
      <LimitNotice
        refusal={declinedCardRefusal}
        viewer={{ plan: "pro", role: "member", activity: "evaluate" }}
        surface="banner"
        onAction={onAction}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Ask to update card" }));
    await waitFor(() => expect(onAction).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("button", { name: "Request sent" })).toBeNull();
    expect(screen.getByRole("button", { name: "Ask to update card" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "Ask to update card" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Request sent" })).toBeInTheDocument(),
    );
  });

  it("maps declined card, spend limit, free/plan limit, and paid credits to distinct request kinds", () => {
    expect(resolveOwnerLimitRequestKind(declinedCardRefusal, "pro")).toBe("update_card");
    expect(
      resolveOwnerLimitRequestKind(
        {
          version: 2,
          code: "ORGANIZATION_SPEND_BUDGET_REACHED",
          category: "spend_budget",
          title: "Spend limit reached",
          summary: "Organization hit spend limit.",
          recovery: { version: 2, primaryAction: "contact_support", actor: "owner_or_admin" },
        },
        "pro",
      ),
    ).toBe("spend_limit");
    expect(
      resolveOwnerLimitRequestKind(
        {
          version: 2,
          code: "INSUFFICIENT_CREDITS",
          category: "credits",
          title: "Out of MCPJam credits",
          summary: "Out of credits.",
          recovery: { version: 2, primaryAction: "upgrade_plan", actor: "owner_or_admin" },
        },
        "free",
      ),
    ).toBe("upgrade");
    expect(
      resolveOwnerLimitRequestKind(
        {
          version: 2,
          code: "INSUFFICIENT_CREDITS",
          category: "credits",
          title: "Out of MCPJam credits",
          summary: "Out of credits.",
          recovery: { version: 2, primaryAction: "buy_credits", actor: "owner_or_admin" },
        },
        "pro",
      ),
    ).toBe("credits");
  });
});
