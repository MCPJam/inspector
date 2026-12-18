import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LimitRefusal } from "@/shared/limit-refusal";
import { CooldownRetryButton } from "../CooldownRetryButton";
import { showLimitToast } from "../LimitNotice";
import { toast } from "@/lib/toast";

vi.mock("@/lib/toast", () => ({
  toast: {
    warning: vi.fn(() => "toast-1"),
    error: vi.fn(() => "toast-2"),
    dismiss: vi.fn(),
  },
}));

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
