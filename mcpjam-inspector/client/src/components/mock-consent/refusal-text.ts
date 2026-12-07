/**
 * What a refused request says. None of these screens sends the browser
 * anywhere: a refused request has no redirect URI anyone checked, so the
 * person starts again from the app instead.
 */
import type { ConsentRefusal } from "./consent-api";

const PROBLEMS: Record<string, (host: string) => string> = {
  timeout: (host) => `${host} didn't answer within 5 seconds.`,
  too_large: (host) => `The document at ${host} is larger than 64 KB.`,
  unreachable: (host) => `MCPJam couldn't connect to ${host}.`,
  bad_status: (host) =>
    `${host} answered with an error instead of the document.`,
  malformed: (host) =>
    `The document at ${host} isn't a client metadata document MCPJam can read.`,
};

/** The heading and lines for a refusal. */
export function refusalText(
  { reason, clientName, clientDocument: document }: ConsentRefusal,
  signedInAs: string | null,
): [string, ...string[]] {
  const client = clientName ?? "the app that sent you here";
  const startAgain = `Start sign-in again from ${client}.`;
  const screens: Record<ConsentRefusal["reason"], [string, ...string[]]> = {
    sign_in_required: [
      "Sign in to MCPJam to continue",
      `${clientName ?? "An app"} wants to sign in to a mock that MCPJam runs. Sign in with an account in the mock's project, and you'll come back to this page.`,
      "You'll see what the app is asking for before anything is sent.",
    ],
    request_not_found: [
      "This sign-in request wasn't found",
      `It was already answered, or the link is incomplete. ${startAgain}`,
    ],
    request_expired: [
      "This sign-in request expired",
      `Sign-in requests last 10 minutes. ${startAgain}`,
    ],
    no_project_access: [
      "You don't have access to this mock",
      `${signedInAs ? `You're signed in as ${signedInAs}, which` : "Your MCPJam account"} isn't a member of the mock's project.`,
      `Switch to an account in that project, or ask a member to invite you. Then start sign-in again from ${client}.`,
    ],
    browser_mismatch: [
      "Finish sign-in in the browser that started it",
      "MCPJam answers a sign-in request only in the browser that started it, and this sign-in started in another one. MCPJam sent no code.",
      `Continue in that browser, or start sign-in again from ${client} in this one. If you didn't start this sign-in, close this tab.`,
    ],
    client_document_unreadable: [
      clientName
        ? `Couldn't read ${clientName}'s client details`
        : "Couldn't read the client's details",
      `${(document && PROBLEMS[document.problem]?.(document.host)) ?? "MCPJam couldn't read the document that describes this client."} MCPJam sent no code.`,
      `${startAgain} If this keeps happening, tell the app's developer.`,
    ],
  };
  return screens[reason];
}
