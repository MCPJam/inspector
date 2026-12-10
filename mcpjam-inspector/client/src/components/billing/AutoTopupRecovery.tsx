import { useRef, useState } from "react";
import { useAction, useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { AppBanner } from "@mcpjam/design-system/app-banner";
import { Button } from "@mcpjam/design-system/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@mcpjam/design-system/card";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { useAutoTopup } from "@/hooks/useAutoTopup";
import {
  buildOrganizationPath,
  useAppNavigate,
  useCurrentSearchParam,
} from "@/lib/app-navigation";
import { loadAutoTopupAuthentication } from "@/lib/auto-topup-stripe";

type PaymentStatus =
  | "awaiting_authentication"
  | "processing"
  | "succeeded"
  | "expired"
  | "failed"
  | "closed";
type Payment = {
  attemptId: string;
  organizationName: string;
  status: PaymentStatus;
  amountCents: number;
  credits: number;
  cardLast4: string | null;
  expiresAt: number;
};
type RecoveryArgs = { organizationId: string; attemptId: string };
type Result =
  | { status: "challenge"; clientSecret: string; sequence: number }
  | { status: "closed" | "busy" | "succeeded" | "processing" | "failed" };

const PAYMENT_PARAM = "autoReloadPayment";
const getPayment = makeFunctionReference<
  "query",
  { organizationId: string; attemptId?: string },
  Payment | null
>("billing/autoTopupRecovery:get");
const begin = makeFunctionReference<"action", RecoveryArgs, Result>(
  "billing/autoTopupPaymentsNode:beginAuthentication",
);
const finish = makeFunctionReference<
  "action",
  RecoveryArgs & { sequence: number },
  Result
>("billing/autoTopupPaymentsNode:finishAuthentication");

export function AutoTopupRecovery({
  organizationId,
}: {
  organizationId: string;
}) {
  const attemptId = useCurrentSearchParam(PAYMENT_PARAM);
  return (
    <ErrorBoundary
      key={`${organizationId}:${attemptId ?? ""}`}
      name="auto_reload_recovery"
      fallback={
        <AppBanner>
          Could not load the auto-reload payment. Reload Billing to try again.
        </AppBanner>
      }
    >
      <Recovery organizationId={organizationId} attemptId={attemptId} />
    </ErrorBoundary>
  );
}

function Recovery({
  organizationId,
  attemptId,
}: {
  organizationId: string;
  attemptId: string | null;
}) {
  const { view, isLoading } = useAutoTopup(organizationId);
  const navigate = useAppNavigate();
  const billingPath = buildOrganizationPath(organizationId, "billing");
  const payment = useQuery(
    getPayment,
    view?.paymentRecoveryAvailable &&
      (attemptId !== null || view.paymentIssue === "authentication_required")
      ? { organizationId, attemptId: attemptId ?? undefined }
      : "skip",
  );
  if (attemptId === null) {
    if (!payment) return null;
    return (
      <AppBanner
        tone={
          payment.status === "awaiting_authentication" ? "warning" : "neutral"
        }
        actions={
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              navigate(
                `${billingPath}?${new URLSearchParams({ [PAYMENT_PARAM]: payment.attemptId })}`,
              );
            }}
          >
            {payment.status === "awaiting_authentication"
              ? "Confirm payment"
              : "View payment"}
          </Button>
        }
      >
        {payment.status === "awaiting_authentication"
          ? "Your bank requires a security check for your auto-reload payment."
          : "Check the status of your auto-reload payment."}
      </AppBanner>
    );
  }
  if (isLoading || (view?.paymentRecoveryAvailable && payment === undefined)) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading auto-reload payment…
      </p>
    );
  }
  if (!payment) {
    return (
      <AppBanner
        tone="neutral"
        actions={
          <Button
            size="sm"
            variant="outline"
            onClick={() => navigate(billingPath)}
          >
            Back to billing
          </Button>
        }
      >
        This auto-reload payment is no longer available.
      </AppBanner>
    );
  }
  return <PaymentPanel payment={payment} organizationId={organizationId} />;
}

const statusCopy: Record<
  Exclude<PaymentStatus, "awaiting_authentication">,
  { title: string; message: string }
> = {
  succeeded: {
    title: "Payment complete",
    message: "The purchased credits were added to your balance.",
  },
  processing: {
    title: "Payment processing",
    message:
      "We’re checking the payment with Stripe. This page will update when we have the result.",
  },
  expired: {
    title: "Confirmation expired",
    message:
      "The confirmation window closed. Open Auto-reload settings to authorize future refills.",
  },
  failed: {
    title: "Payment did not complete",
    message:
      "Open Auto-reload settings to review your card and authorize future refills.",
  },
  closed: {
    title: "Payment closed",
    message: "This auto-reload payment is no longer eligible for confirmation.",
  },
};

function PaymentPanel({
  payment,
  organizationId,
}: {
  payment: Payment;
  organizationId: string;
}) {
  const start = useAction(begin);
  const complete = useAction(finish);
  const confirming = useRef(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const args = { organizationId, attemptId: payment.attemptId };
  const confirm = async () => {
    if (confirming.current) return;
    confirming.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      const authenticate = await loadAutoTopupAuthentication(
        import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY ?? "",
      );
      let result = await start(args);
      if (result.status === "challenge") {
        const { sequence, clientSecret } = result;
        // Even an interrupted challenge can be followed by a Stripe state change.
        try {
          await authenticate({ clientSecret });
        } finally {
          result = await complete({ ...args, sequence });
        }
      }
      if (result.status === "busy") {
        setFeedback(
          "A confirmation is already in progress. Wait a moment, then try again.",
        );
      } else if (result.status === "closed" || result.status === "failed") {
        setFeedback(
          "The bank check did not complete. If this payment is still open, select Confirm payment to try again.",
        );
      }
    } catch {
      setFeedback(
        "Could not complete the bank security check. Select Confirm payment to try again.",
      );
    } finally {
      confirming.current = false;
      setBusy(false);
    }
  };
  const amount = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(payment.amountCents / 100);
  const { status } = payment;
  const awaiting = status === "awaiting_authentication";
  const copy = status === "awaiting_authentication" ? null : statusCopy[status];
  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          {copy?.title ?? `Confirm your ${amount} payment`}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p
          role={awaiting ? undefined : "status"}
          className="text-sm text-muted-foreground"
        >
          {copy?.message ??
            "Your bank requires an additional security check. Automatic reloads are paused while this payment awaits confirmation. Credits will be added once payment succeeds."}
        </p>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
          <dt className="text-muted-foreground">Organization</dt>
          <dd>{payment.organizationName}</dd>
          <dt className="text-muted-foreground">Amount</dt>
          <dd>{amount}</dd>
          <dt className="text-muted-foreground">Credits</dt>
          <dd>{payment.credits.toLocaleString()}</dd>
          {payment.cardLast4 && (
            <>
              <dt className="text-muted-foreground">Card</dt>
              <dd>Ending in {payment.cardLast4}</dd>
            </>
          )}
          {awaiting && (
            <>
              <dt className="text-muted-foreground">Confirm by</dt>
              <dd>
                <time dateTime={new Date(payment.expiresAt).toISOString()}>
                  {new Date(payment.expiresAt).toLocaleString(undefined, {
                    month: "short",
                    day: "numeric",
                    year: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                    timeZoneName: "short",
                  })}
                </time>
              </dd>
            </>
          )}
        </dl>
        {awaiting && feedback && <AppBanner>{feedback}</AppBanner>}
        {awaiting && (
          <Button disabled={busy} onClick={() => void confirm()}>
            {busy ? "Checking payment…" : "Confirm payment"}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
