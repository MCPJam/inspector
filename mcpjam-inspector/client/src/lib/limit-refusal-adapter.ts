import type { LimitRefusal } from "@/shared/limit-refusal";
import {
  AUTO_TOPUP_DECLINED_CODE,
  AUTO_TOPUP_DECLINED_MESSAGE,
  AUTO_TOPUP_DECLINED_TITLE,
  SPEND_BUDGET_REACHED_MESSAGE,
} from "@/lib/mcpjam-limit";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isLimitRefusal(value: unknown): value is LimitRefusal {
  if (!isRecord(value)) return false;
  if (value.version !== 2) return false;
  if (typeof value.code !== "string" || typeof value.category !== "string") {
    return false;
  }
  if (typeof value.title !== "string" || typeof value.summary !== "string") {
    return false;
  }
  const recovery = value.recovery;
  if (!isRecord(recovery) || recovery.version !== 2) return false;
  return (
    typeof recovery.primaryAction === "string" &&
    typeof recovery.actor === "string"
  );
}

/**
 * Extracts a structured `LimitRefusal` v2 payload from an error object,
 * ConvexError data envelope, HTTP response JSON, or serialized JSON string.
 */
export function extractLimitRefusal(input: unknown): LimitRefusal | null {
  if (!input) return null;

  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed.startsWith("{")) return null;
    try {
      return extractLimitRefusal(JSON.parse(trimmed));
    } catch {
      return null;
    }
  }

  if (isLimitRefusal(input)) return input;
  if (!isRecord(input)) return null;

  if (isLimitRefusal(input.refusal)) return input.refusal;
  if (isRecord(input.details) && isLimitRefusal(input.details.refusal)) {
    return input.details.refusal;
  }
  if (isRecord(input.data)) {
    if (isLimitRefusal(input.data.refusal)) return input.data.refusal;
    if (
      isRecord(input.data.details) &&
      isLimitRefusal(input.data.details.refusal)
    ) {
      return input.data.details.refusal;
    }
  }
  if (isRecord(input.error)) {
    const nested = extractLimitRefusal(input.error);
    if (nested) return nested;
  }

  return null;
}

export function buildSpendBudgetRefusal(options?: {
  summary?: string;
  targetUrl?: string;
}): LimitRefusal {
  return {
    version: 2,
    code: "ORGANIZATION_SPEND_BUDGET_REACHED",
    category: "spend_budget",
    title: "Spend budget reached",
    summary: options?.summary || SPEND_BUDGET_REACHED_MESSAGE,
    recovery: {
      version: 2,
      primaryAction: "raise_budget",
      actor: "owner_or_admin",
      ...(options?.targetUrl ? { targetUrl: options.targetUrl } : {}),
    },
  };
}

export function buildAutoTopupDeclinedRefusal(options?: {
  summary?: string;
  targetUrl?: string;
}): LimitRefusal {
  return {
    version: 2,
    code: AUTO_TOPUP_DECLINED_CODE,
    category: "credits",
    title: AUTO_TOPUP_DECLINED_TITLE,
    summary: options?.summary || AUTO_TOPUP_DECLINED_MESSAGE,
    recovery: {
      version: 2,
      primaryAction: "update_card",
      actor: "owner_or_admin",
      ...(options?.targetUrl ? { targetUrl: options.targetUrl } : {}),
    },
  };
}

export function buildPlatformCapacityRefusal(options?: {
  retryAfterMs?: number;
  summary?: string;
}): LimitRefusal {
  return {
    version: 2,
    code: "mcpjam_rate_limit",
    category: "platform_capacity",
    title: "Couldn't reach the model right now",
    summary:
      options?.summary ||
      "Too many requests. Try again in a moment.",
    ...(typeof options?.retryAfterMs === "number" && options.retryAfterMs > 0
      ? { facts: { retryAfterMs: options.retryAfterMs } }
      : {}),
    recovery: {
      version: 2,
      primaryAction: "retry_after_wait",
      actor: "time",
    },
  };
}

export function buildVoiceBudgetRefusal(options?: {
  summary?: string;
  retryAfterMs?: number;
}): LimitRefusal {
  const isThrottle =
    typeof options?.retryAfterMs === "number" && options.retryAfterMs > 0;
  return {
    version: 2,
    code: isThrottle ? "voice_rate_limited" : "voice_budget_exhausted",
    category: isThrottle ? "rate_limit" : "plan_limit",
    title: isThrottle
      ? "Too many voice requests"
      : "Daily voice input limit reached",
    summary:
      options?.summary ||
      "You've used today's voice input allowance. Type your message, or upgrade for higher daily limits.",
    ...(isThrottle ? { facts: { retryAfterMs: options.retryAfterMs } } : {}),
    recovery: {
      version: 2,
      primaryAction: isThrottle ? "retry_after_wait" : "upgrade_plan",
      ...(isThrottle ? {} : { secondaryAction: "see_plans" }),
      actor: isThrottle ? "time" : "owner_or_admin",
    },
  };
}

export function buildGenerationRateLimitRefusal(options?: {
  summary?: string;
  retryAfterMs?: number;
  isGuest?: boolean;
}): LimitRefusal {
  if (options?.isGuest) {
    return {
      version: 2,
      code: "generation_rate_limited",
      category: "plan_limit",
      title: "Sign in for more generations",
      summary:
        options?.summary ||
        "You've reached the guest generation limit. Sign in to keep generating.",
      recovery: {
        version: 2,
        primaryAction: "sign_in",
        actor: "caller",
      },
    };
  }
  const hasCooldown =
    typeof options?.retryAfterMs === "number" && options.retryAfterMs > 0;
  return {
    version: 2,
    code: "generation_rate_limited",
    category: hasCooldown ? "rate_limit" : "plan_limit",
    title: hasCooldown
      ? "Too many generation requests"
      : "Daily generation limit reached",
    summary:
      options?.summary ||
      (hasCooldown
        ? "Too many generation requests. Try again in a moment."
        : "You've reached today's generation allowance. Upgrade your plan for higher daily limits."),
    ...(hasCooldown ? { facts: { retryAfterMs: options.retryAfterMs } } : {}),
    recovery: {
      version: 2,
      primaryAction: hasCooldown ? "retry_after_wait" : "upgrade_plan",
      ...(hasCooldown ? {} : { secondaryAction: "see_plans" }),
      actor: hasCooldown ? "time" : "owner_or_admin",
    },
  };
}

export function buildNativeHarnessTrialRefusal(options?: {
  summary?: string;
}): LimitRefusal {
  return {
    version: 2,
    code: "native_harness_trial_exhausted",
    category: "plan_limit",
    title: "Native harness trial finished",
    summary:
      options?.summary ||
      "This organization has used its free native harness turns. Upgrade your plan or switch to MCPJam Harness to continue.",
    recovery: {
      version: 2,
      primaryAction: "upgrade_plan",
      secondaryAction: "switch_harness",
      actor: "owner_or_admin",
    },
  };
}

export function buildAiAnalysisQuotaRefusal(options: {
  surface: "evals" | "swarms";
  summary?: string;
}): LimitRefusal {
  return {
    version: 2,
    code: "ai_analysis_quota_exceeded",
    category: "plan_limit",
    title: "Daily AI analysis allowance reached",
    summary:
      options.summary ||
      (options.surface === "swarms"
        ? "Session analysis was skipped because today's AI analysis allowance is used up. Allowance resets tomorrow, or upgrade for higher daily limits."
        : "AI analysis was skipped because today's allowance is used up. Allowance resets tomorrow, or upgrade for higher daily limits."),
    recovery: {
      version: 2,
      primaryAction: "upgrade_plan",
      secondaryAction: "see_plans",
      actor: "owner_or_admin",
    },
  };
}
