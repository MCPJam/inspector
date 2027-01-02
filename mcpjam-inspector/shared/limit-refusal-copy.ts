import type {
  LimitRefusal,
  LimitViewerContext,
  ResolvedLimitMove,
} from "./limit-refusal.js";

export function formatBillingRequestNotice(
  buttonLabel: string,
  options?: { leadWithOr?: boolean },
): string {
  const normalized = buttonLabel.trim().toLowerCase();
  let phrase: string;
  if (normalized === "request upgrade") {
    phrase = "requesting an upgrade emails whoever manages billing.";
  } else if (normalized === "request credits") {
    phrase = "requesting credits emails whoever manages billing.";
  } else if (normalized === "ask to update card") {
    phrase = "asking to update the card emails whoever manages billing.";
  } else if (normalized === "ask to update") {
    phrase = "asking to update emails whoever manages billing.";
  } else {
    phrase = "this request emails whoever manages billing.";
  }
  return options?.leadWithOr
    ? `Or, ${phrase}`
    : `${phrase[0].toUpperCase()}${phrase.slice(1)}`;
}

export function withAskOwnerNotice(
  summary: string,
  primaryMove: ResolvedLimitMove | null,
  secondaryMove: ResolvedLimitMove | null,
  options?: { leadWithOr?: boolean },
): string {
  const askMove =
    primaryMove?.action === "ask_owner"
      ? primaryMove
      : secondaryMove?.action === "ask_owner"
        ? secondaryMove
        : null;
  if (!askMove) return summary;
  const notice = formatBillingRequestNotice(askMove.label, options);
  if (/emails whoever manages billing/i.test(summary)) return summary;
  const trimmed = summary.trim();
  if (!trimmed) return notice;
  const separator = /[.!?]$/.test(trimmed) ? " " : ". ";
  return `${trimmed}${separator}${notice}`;
}

export function stripApiKeySentence(summary: string): string {
  return summary
    .replace(/\s*[^.!?]*\bAPI key\b[^.!?]*[.!?]?/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function formatCreditsSummary(
  summary: string,
  ctx: LimitViewerContext,
  primaryMove: ResolvedLimitMove | null,
  secondaryMove: ResolvedLimitMove | null,
): string {
  const hasByok =
    primaryMove?.action === "use_byok" || secondaryMove?.action === "use_byok";
  let text = hasByok ? summary.trim() : stripApiKeySentence(summary);
  if (ctx.plan === "free") {
    text = text.replace(
      /ran out of MCPJam credits\.?/gi,
      "ran out of today's free MCPJam credits, which reset daily.",
    );
    text = text.replace(
      /for this billing period\.?/gi,
      "today. Free credits reset daily.",
    );
    if (!/reset/i.test(text) && /out of|used all/i.test(text)) {
      text = `${text.replace(/[.!?]*$/, "")}. Free credits reset daily.`;
    }
  }
  return text;
}

export function buildLimitCopyMessage(
  refusal: LimitRefusal | null | undefined,
  ctx?: Pick<LimitViewerContext, "plan">,
): string {
  if (!refusal) {
    return "We hit a limit in MCPJam. Could you review our organization plan or credits so we can continue?";
  }
  if (refusal.code === "auto_topup_declined") {
    return "Our MCPJam auto-reload card was declined and refills are paused. Could you update the billing card so we can keep running?";
  }
  if (refusal.category === "spend_budget") {
    return "Our organization hit its MCPJam spend limit. Could you review the spend limit or contact MCPJam support so we can continue?";
  }
  if (refusal.code === "native_harness_trial_exhausted") {
    return "Our organization used its free native harness runs in MCPJam. Could you upgrade our plan to Pro so we can keep using native harnesses?";
  }
  if (refusal.code === "ai_analysis_quota_exceeded") {
    return !ctx?.plan || ctx.plan === "free"
      ? "Our organization reached today's 12 automatic AI analyses on the Free plan in MCPJam. Could you upgrade our plan to Pro for up to 50 automatic analyses per day?"
      : "Our organization reached today's 50 automatic AI analyses limit in MCPJam, which resets daily. Manual analysis is still available.";
  }
  if (refusal.code === "generation_rate_limited") {
    return "Our organization used today's 50 free test-case generations in MCPJam. Could you upgrade our plan to Pro for unlimited daily generations?";
  }
  if (refusal.category === "credits") {
    return ctx?.plan === "free"
      ? "Our organization ran out of free MCPJam credits. Could you upgrade our plan to Pro so we can continue?"
      : "Our organization ran out of MCPJam credits. Could you add credits or update our plan so we can continue?";
  }
  return `We hit a limit in MCPJam (${refusal.title}). Could you review our organization plan or credits so we can continue?`;
}

function formatMidRunCreditsMemberSummary(
  refusal: LimitRefusal,
  ctx: LimitViewerContext,
): string | null {
  const finished = refusal.facts?.used;
  const total = refusal.facts?.cap;
  if (
    typeof finished === "number" &&
    typeof total === "number" &&
    total > 0
  ) {
    const stopped = Math.max(0, total - finished);
    const unit = refusal.facts?.unit ?? "sessions";
    const reason =
      ctx.plan === "free"
        ? "today's free MCPJam credits, which reset daily."
        : "MCPJam credits.";
    return `${finished} of ${total} ${unit} finished and were saved. The other ${stopped} stopped because your organization ran out of ${reason}`;
  }
  const match = refusal.summary.match(
    /^(\d+)\s+of\s+(\d+)\s+(sessions|runs|iterations)\s+(?:completed|finished)\s+and\s+(?:were\s+)?saved\.\s*(?:The\s+other\s+)?(\d+)/i,
  );
  if (!match) return null;
  const [, doneStr, totalStr, unit, stoppedStr] = match;
  const reason =
    ctx.plan === "free"
      ? "today's free MCPJam credits, which reset daily."
      : "MCPJam credits.";
  return `${doneStr} of ${totalStr} ${unit.toLowerCase()} finished and were saved. The other ${stoppedStr} stopped because your organization ran out of ${reason}`;
}

export function buildMemberBaseSummary(
  refusal: LimitRefusal,
  ctx: LimitViewerContext,
  options: { summaryOverride?: string; byok: boolean; preferSwitchHarness?: boolean },
  primaryMove: ResolvedLimitMove | null,
  secondaryMove: ResolvedLimitMove | null,
): { summary: string; leadWithOr: boolean } {
  const lead = options.byok || Boolean(options.preferSwitchHarness);
  if (options.summaryOverride !== undefined) {
    return { summary: options.summaryOverride, leadWithOr: lead };
  }
  if (refusal.code === "generation_rate_limited" && ctx.plan === "free") {
    return {
      summary: "You've used today's 50 free test-case generations, and they reset daily. Pro has unlimited generations.",
      leadWithOr: false,
    };
  }
  if (refusal.code === "ai_analysis_quota_exceeded" && ctx.plan === "free") {
    return {
      summary: "Automatic AI analysis was skipped because your organization reached today's 12 free automatic analyses, which reset daily. Manual analysis is still available, and Pro raises the automatic limit to 50 per day.",
      leadWithOr: false,
    };
  }
  if (refusal.code === "native_harness_trial_exhausted" && ctx.plan === "free") {
    return {
      summary: "This organization has used its free native harness runs. You can keep going on the MCPJam harness.",
      leadWithOr: true,
    };
  }
  if (refusal.code === "voice_budget_exhausted") {
    return {
      summary: refusal.summary.trim(),
      leadWithOr: options.byok,
    };
  }
  if (refusal.category === "credits" && refusal.code !== "auto_topup_declined") {
    const midRun = formatMidRunCreditsMemberSummary(refusal, ctx);
    if (midRun) return { summary: midRun, leadWithOr: false };
    if (typeof refusal.facts?.available === "number" && refusal.facts.available > 0) {
      return {
        summary: formatCreditsSummary(refusal.summary, ctx, primaryMove, secondaryMove),
        leadWithOr: options.byok,
      };
    }
    if (ctx.plan === "free") {
      return {
        summary: options.byok
          ? "You've used today's free MCPJam credits, and they reset daily. Adding your own API key covers model calls in Playground."
          : "You've used today's free MCPJam credits, and they reset daily.",
        leadWithOr: options.byok,
      };
    }
    if (options.byok) {
      return {
        summary: "You've used this month's MCPJam credits. Adding your own API key covers model calls in Playground.",
        leadWithOr: true,
      };
    }
    return {
      summary: formatCreditsSummary(refusal.summary, ctx, primaryMove, secondaryMove),
      leadWithOr: false,
    };
  }
  return {
    summary: refusal.summary.replace(/\bspend\s+cap\b/gi, "spend limit"),
    leadWithOr: lead,
  };
}
