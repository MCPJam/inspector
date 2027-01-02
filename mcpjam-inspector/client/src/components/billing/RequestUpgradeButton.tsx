import { Button } from "@mcpjam/design-system/button";
import { track } from "@/lib/analytics";
import type { UpgradeOrigin } from "@/hooks/use-upgrade-checkout";

export interface UpgradeRequestRecipient {
  email: string;
  name?: string | null;
}

/**
 * `arrangeCredits`: the organization is invoiced, so no plan or checkout sells
 * it more credits and the owner has to ask MCPJam support for them.
 */
export type UpgradeRequestAction = "upgrade" | "buyCredits" | "arrangeCredits";

/** A limit wall, or the Plans page where a non-owner asks without one. */
export type UpgradeRequestOrigin = UpgradeOrigin | "plans";

/** What stopped the requester, in the upgrade request, by the wall they hit. */
const UPGRADE_REQUEST_REASON: Record<UpgradeRequestOrigin, string> = {
  credits:
    "Our organization has run out of MCPJam credits, so we can't continue testing until credits reset or we upgrade.",
  evals:
    "I've hit the free plan's eval iteration limit on MCPJam and can't run evals until it resets.",
  native_harness:
    "Our organization has used its free native harness turns on MCPJam, so our clients can't run on their native harnesses until we upgrade.",
  sidebar:
    "I'd like our organization on a paid MCPJam plan, so our credits roll over and we can top up when we run low.",
  plans:
    "I'd like our organization on a higher MCPJam plan, and only owners can change it.",
};

/** Ends "…with the steps to", under the request button. */
const REQUEST_STEPS_LABEL: Record<UpgradeRequestAction, string> = {
  upgrade: "upgrade",
  buyCredits: "buy credits",
  arrangeCredits: "arrange credits",
};

/**
 * Builds the owner-facing request. Exported so a test can assert the body
 * without reading it off a URL-encoded href by eye.
 */
export function buildUpgradeRequestMail(params: {
  recipients: UpgradeRequestRecipient[];
  organizationName: string;
  teamName: string;
  origin: UpgradeRequestOrigin;
  requestAction?: UpgradeRequestAction;
  /** The refusal's own recovery link, handed on so the owner can open it. */
  link?: string;
}): string | null {
  const {
    recipients,
    organizationName,
    teamName,
    origin,
    requestAction = "upgrade",
    link,
  } = params;
  // Encoded per address, not over the joined list: a legal local part can
  // contain `#`, `?` or `%`, and raw those end the mailto path early — the
  // browser reads the rest as a fragment/query, so the recipient is truncated
  // and the subject and body are dropped. The `,` separators stay literal.
  //
  // `@` is restored: it separates local part from domain in the addr-spec, so
  // RFC 6068 keeps it literal and encodes only within the parts (its own
  // example is `mailto:gorby%25kremvax@example.com`). Browsers accept `%40`,
  // but a literal `@` is what the spec asks for.
  const to = recipients
    .map((r) => r.email)
    .filter(Boolean)
    .map((email) => encodeURIComponent(email).replace(/%40/g, "@"));
  if (to.length === 0) return null;

  const firstName = recipients[0]?.name?.trim().split(/\s+/)[0];
  const greeting = firstName ? `Hi ${firstName},` : "Hi,";
  const blocked =
    requestAction === "upgrade"
      ? UPGRADE_REQUEST_REASON[origin]
      : "Our organization has run out of MCPJam credits.";

  const subject = {
    upgrade: `Upgrade request: MCPJam ${teamName} plan for ${organizationName}`,
    buyCredits: `Credit purchase request for ${organizationName}`,
    arrangeCredits: `Credit request for ${organizationName}`,
  }[requestAction];
  const request = {
    upgrade: `Could you upgrade ${organizationName} to the ${teamName} plan?`,
    buyCredits: `Could you buy more shared credits for ${organizationName} so we can continue testing before our included allowance renews?`,
    arrangeCredits: `Could you ask MCPJam support to arrange more credits for ${organizationName}?`,
  }[requestAction];
  const steps = {
    upgrade: [
      "1. Open MCPJam, go to your organization's settings, then select Plans.",
      `2. Under the ${teamName} plan, pick Annual or Monthly.`,
      "3. Click Upgrade and finish checkout with Stripe.",
    ],
    buyCredits: [
      "1. Open MCPJam, go to your organization's settings, then select Usage & billing.",
      "2. Under Credits, click Buy credits.",
      "3. Choose an amount and finish checkout with Stripe.",
    ],
    // An invoiced organization has no checkout; MCPJam adds its credits.
    arrangeCredits: [
      "1. Email MCPJam support at founders@mcpjam.com.",
      `2. Ask them to add credits to ${organizationName}.`,
    ],
  }[requestAction];
  const body = [
    greeting,
    "",
    blocked,
    request,
    ...(link ? ["", "This link opens the right page in MCPJam.", link] : []),
    "",
    "Here's how:",
    ...steps,
    "",
    "Thanks",
  ].join("\n");

  return `mailto:${to.join(",")}?subject=${encodeURIComponent(
    subject,
  )}&body=${encodeURIComponent(body)}`;
}

export interface CreditEngagementContext {
  surface: string | null;
  current_plan?: string;
  effective_plan?: string;
}

interface RequestUpgradeButtonProps {
  recipients: UpgradeRequestRecipient[];
  organizationName: string;
  teamName: string;
  origin: UpgradeRequestOrigin;
  limitKind: string;
  requestAction?: UpgradeRequestAction;
  link?: string;
  organizationId?: string | null;
  engagementContext?: CreditEngagementContext;
  location?: string;
  /** The person asked an owner; the limit dialog records it as their next step. */
  onRequested?: () => void;
}

/**
 * The escape hatch for someone who can't upgrade themselves. Renders a
 * `mailto:` anchor rather than a scripted navigation: it matches the existing
 * mail links in SupportTab and the chat error surface, the browser handles it,
 * and the href is directly assertable.
 *
 * The label says "Email" because that is what happens. Nothing here sends
 * anything on the user's behalf, and claiming otherwise would be a lie the
 * first time someone's mail client doesn't open. Sending server-side would
 * need a Convex action that doesn't exist yet.
 *
 * Renders nothing when no owner address resolves, so nobody gets a button that
 * opens an empty draft.
 */
export function RequestUpgradeButton({
  recipients,
  organizationName,
  teamName,
  origin,
  limitKind,
  requestAction = "upgrade",
  link,
  organizationId,
  engagementContext,
  location = "plan_limit_dialog",
  onRequested,
}: RequestUpgradeButtonProps) {
  const href = buildUpgradeRequestMail({
    recipients,
    organizationName,
    teamName,
    origin,
    requestAction,
    link,
  });
  if (!href) return null;

  const recipientLabel =
    recipients[0]?.name?.trim() || recipients[0]?.email || "your owner";
  const extraCount = recipients.length - 1;

  return (
    <div className="space-y-1.5">
      <Button asChild className="w-full">
        <a
          href={href}
          data-testid="request-upgrade-mail"
          onClick={() => {
            // This is synchronous and failure-isolated, so the browser never
            // waits for analytics before opening the mail client.
            track("plan_limit_upgrade_requested", {
              ...engagementContext,
              outcome: "email_draft_requested",
              location,
              limit_kind: limitKind,
              origin,
              organization_id: organizationId,
              recipient_count: recipients.length,
              has_named_recipient: recipients.some((recipient) =>
                Boolean(recipient.name?.trim()),
              ),
              request_action: requestAction,
            });
            onRequested?.();
          }}
        >
          {requestAction === "upgrade" ? "Request upgrade" : "Request credits"}
        </a>
      </Button>
      <p className="text-xs text-muted-foreground">
        Opens a draft to {recipientLabel}
        {extraCount > 0
          ? ` and ${extraCount} other owner${extraCount === 1 ? "" : "s"}`
          : ""}
        , with the steps to {REQUEST_STEPS_LABEL[requestAction]}.
      </p>
    </div>
  );
}
