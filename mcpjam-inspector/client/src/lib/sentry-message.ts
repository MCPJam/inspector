import * as Sentry from "@sentry/react";

/**
 * Files a message with Sentry. It lives apart from Sentry's setup in
 * `sentry.ts`, whose drop policy and query diagnostics the client page's
 * import graph must not reach, so a reporter the page reaches loads the SDK
 * alone.
 */
export function captureSentryMessage(
  message: string,
  context: Parameters<typeof Sentry.captureMessage>[1],
): void {
  if (
    context &&
    typeof context === "object" &&
    "tags" in context &&
    context.tags?.source === "chat_auth_resume"
  ) {
    // Recovery can report on the OAuth callback page. Do not attach the URL
    // or console/network breadcrumbs (which may contain a code or raw state).
    Sentry.withScope((scope) => {
      scope.addEventProcessor((event) => ({
        ...event,
        request: undefined,
        breadcrumbs: [],
        contexts: undefined,
      }));
      Sentry.captureMessage(message, context);
    });
    return;
  }
  Sentry.captureMessage(message, context);
}
