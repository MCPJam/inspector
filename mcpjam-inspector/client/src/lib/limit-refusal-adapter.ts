import {
  formatWaitDuration,
  type LimitRefusal,
} from "@/shared/limit-refusal";
import {
  AUTO_TOPUP_DECLINED_CODE,
  AUTO_TOPUP_DECLINED_MESSAGE,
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
  const summary = options?.summary
    ? options.summary.replace(/\bspend\s+cap\b/gi, "spend limit")
    : "Your organization reached its configured spend limit. Contact support to review or update the spend limit.";
  return {
    version: 2,
    code: "ORGANIZATION_SPEND_BUDGET_REACHED",
    category: "spend_budget",
    title: "Organization spend limit reached",
    summary,
    recovery: {
      version: 2,
      primaryAction: "contact_support",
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
    title: "Auto-reload is paused",
    summary:
      options?.summary ||
      AUTO_TOPUP_DECLINED_MESSAGE ||
      "Auto-reload is paused because your card was declined. Update your card to resume automatic refills.",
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
  const hasCooldown =
    typeof options?.retryAfterMs === "number" && options.retryAfterMs > 0;
  const waitText = hasCooldown
    ? `Try again in ${formatWaitDuration(options.retryAfterMs!)}.`
    : "Try again in a moment.";
  return {
    version: 2,
    code: "mcpjam_rate_limit",
    category: "platform_capacity",
    title: "MCPJam's model capacity is busy right now",
    summary: `${waitText} Your credits weren't charged.`,
    ...(hasCooldown ? { facts: { retryAfterMs: options.retryAfterMs } } : {}),
    recovery: {
      version: 2,
      primaryAction: "retry_after_wait",
      actor: "time",
    },
  };
}

export function buildEvalLaunchRateLimitRefusal(options?: {
  retryAfterMs?: number;
}): LimitRefusal {
  const hasCooldown =
    typeof options?.retryAfterMs === "number" && options.retryAfterMs > 0;
  const waitText = hasCooldown
    ? `Wait ${formatWaitDuration(options.retryAfterMs!)} before starting another run.`
    : "Wait a moment before starting another run.";
  return {
    version: 2,
    code: "EVAL_RATE_LIMITED",
    category: "rate_limit",
    title: "Too many eval runs started at once",
    summary: waitText,
    ...(hasCooldown ? { facts: { retryAfterMs: options.retryAfterMs } } : {}),
    recovery: {
      version: 2,
      primaryAction: "retry_after_wait",
      actor: "time",
    },
  };
}

export function buildVoiceConcurrencyRefusal(options?: {
  retryAfterMs?: number;
}): LimitRefusal {
  const hasWait =
    typeof options?.retryAfterMs === "number" && options.retryAfterMs > 0;
  return {
    version: 2,
    code: "voice_transcription_in_progress",
    category: "rate_limit",
    title: hasWait
      ? `Another voice message is still processing. Try again in ${formatWaitDuration(options.retryAfterMs!)}.`
      : "Another voice message is still processing. Try again in a moment.",
    summary: "",
    ...(hasWait ? { facts: { retryAfterMs: options.retryAfterMs } } : {}),
    recovery: {
      version: 2,
      primaryAction: "retry_after_wait",
      actor: "time",
    },
  };
}

export function buildVoiceRateLimitRefusal(options?: {
  summary?: string;
  retryAfterMs?: number;
}): LimitRefusal {
  const hasCooldown =
    typeof options?.retryAfterMs === "number" && options.retryAfterMs > 0;
  return {
    version: 2,
    code: "voice_rate_limited",
    category: "rate_limit",
    title: "Voice input is temporarily rate limited",
    summary:
      options?.summary ||
      (hasCooldown
        ? `Try again in ${formatWaitDuration(options.retryAfterMs!)}.`
        : "Try again in a moment."),
    ...(hasCooldown ? { facts: { retryAfterMs: options.retryAfterMs } } : {}),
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
  const hasWait =
    typeof options?.retryAfterMs === "number" && options.retryAfterMs > 0;
  const baseSummary =
    options?.summary?.trim() ||
    "Voice input uses your organization's MCPJam credits. Type your message instead, or add credits to keep using voice.";
  const summary =
    hasWait && !/try again in/i.test(baseSummary)
      ? `${baseSummary.replace(/[.!?]*$/, "")}. Try again in ${formatWaitDuration(options.retryAfterMs!)}.`
      : baseSummary;
  return {
    version: 2,
    code: "voice_budget_exhausted",
    category: "credits",
    title: "Out of MCPJam credits",
    summary,
    ...(hasWait ? { facts: { retryAfterMs: options.retryAfterMs } } : {}),
    recovery: {
      version: 2,
      primaryAction: "upgrade_plan",
      secondaryAction: "see_plans",
      actor: "owner_or_admin",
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
      title: "Daily generation limit reached",
      summary:
        options?.summary ||
        "You've used today's 5 guest generations. Create a free account for 50 daily generations.",
      recovery: {
        version: 2,
        primaryAction: "sign_in",
        secondaryAction: "see_plans",
        actor: "caller",
      },
    };
  }
  const hasCooldown =
    typeof options?.retryAfterMs === "number" && options.retryAfterMs > 0;
  if (hasCooldown) {
    return {
      version: 2,
      code: "generation_rate_limited",
      category: "rate_limit",
      title: `Too many generation requests right now. Try again in ${formatWaitDuration(options.retryAfterMs!)}.`,
      summary: "",
      facts: { retryAfterMs: options.retryAfterMs },
      recovery: {
        version: 2,
        primaryAction: "retry_after_wait",
        actor: "time",
      },
    };
  }
  return {
    version: 2,
    code: "generation_rate_limited",
    category: "plan_limit",
    title: "Daily generation limit reached",
    summary:
      options?.summary ||
      "You've used today's 50 free test-case generations. Upgrade to Pro for unlimited daily generations, or try again tomorrow.",
    recovery: {
      version: 2,
      primaryAction: "upgrade_plan",
      secondaryAction: "see_plans",
      actor: "owner_or_admin",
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
      "This organization has used its free runs on native harnesses. Upgrade your plan to keep using them, or switch to MCPJam Harness.",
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
    title: "Daily AI analysis limit reached",
    summary:
      options.summary ||
      (options.surface === "swarms"
        ? "Automatic session analysis was skipped because your organization reached today's automatic analysis limit (12/day on Free, 50/day on Pro), which resets daily. Manual analysis is still available."
        : "Automatic AI analysis was skipped because your organization reached today's automatic analysis limit (12/day on Free, 50/day on Pro), which resets daily. Manual analysis is still available."),
    recovery: {
      version: 2,
      primaryAction: "upgrade_plan",
      secondaryAction: "see_plans",
      actor: "owner_or_admin",
    },
  };
}
