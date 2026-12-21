/**
 * Generation failures the UI has to tell apart, by their message.
 *
 * The generation stream carries an error as a STRING, not a code, so the page
 * that renders it can only recognise a failure by the text the server threw.
 * Keeping both messages here means the server's copy and the client's test for
 * it cannot drift apart silently — a reworded message that only one side knew
 * about is how "Retry generation" ended up offered for a failure retrying
 * could never fix.
 */

/**
 * The selected scope asks for read-only tools and this snapshot has none.
 *
 * DETERMINISTIC: the same request fails the same way every time, because
 * nothing about it depends on the model. Retrying is not a way out — changing
 * the scope, or annotating the tools, is.
 */
export const NO_READ_ONLY_TOOLS_MESSAGE =
  "No tools are marked read-only on these servers. Choose Read and write or add read-only tool annotations, then try again.";

/**
 * The model produced cases, but none stayed inside the read-only scope.
 *
 * Retrying CAN work here: which cases come back is model-dependent, so this is
 * a different failure from the one above despite naming the same setting.
 */
export const NO_READ_ONLY_CASES_MESSAGE =
  "No read-only cases matched the selected scope. Try generating again or choose Read and write.";

/**
 * True when re-sending the SAME request cannot succeed, so the only honest
 * offer is to change the settings rather than to try again.
 */
export function isUnretryableGenerationScope(
  message: string | undefined,
): boolean {
  return message === NO_READ_ONLY_TOOLS_MESSAGE;
}

const UNREACHABLE_SERVER_PREFIX = "Couldn't reach ";
const LIST_TOOLS_REFUSAL_PREFIX = "Couldn't list tools from ";
const BACKEND_LIST_TOOLS_REFUSAL_PREFIX = "Couldn't list tools for ";
const UNREACHABLE_SERVER_SUFFIX_SINGULAR =
  ". Reconnect it in Servers or pick another server in Suite settings.";
const UNREACHABLE_SERVER_SUFFIX_PLURAL =
  ". Reconnect them in Servers or pick another server in Suite settings.";
const COMBINED_DISCOVERY_SUFFIX =
  "Reconnect or pick another server in Suite settings.";

function formatServerList(serverNames: readonly string[]): string {
  if (serverNames.length === 1) return serverNames[0];
  if (serverNames.length === 2) return `${serverNames[0]} and ${serverNames[1]}`;
  return `${serverNames.slice(0, -1).join(", ")}, and ${serverNames[serverNames.length - 1]}`;
}

function ensureSentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

export interface GenerationToolListingRefusal {
  serverName: string;
  reason: string;
}

/**
 * One or more suite servers failed tool discovery before case generation could
 * start. Naming the unreachable server(s) here keeps the server's response and
 * the client's recovery-action check in sync.
 */
export function formatUnreachableGenerationServersMessage(
  serverNames: readonly string[],
): string {
  const names = [...new Set(serverNames.map((n) => n.trim()).filter(Boolean))];
  if (names.length === 0) {
    return `${UNREACHABLE_SERVER_PREFIX}the suite's servers${UNREACHABLE_SERVER_SUFFIX_PLURAL}`;
  }
  const suffix =
    names.length === 1
      ? UNREACHABLE_SERVER_SUFFIX_SINGULAR
      : UNREACHABLE_SERVER_SUFFIX_PLURAL;
  return `${UNREACHABLE_SERVER_PREFIX}${formatServerList(names)}${suffix}`;
}

export function formatGenerationServerDiscoveryError(options: {
  unreachableServers: readonly string[];
  refusedServers: readonly GenerationToolListingRefusal[];
}): string {
  const unreachableNames = [
    ...new Set(options.unreachableServers.map((n) => n.trim()).filter(Boolean)),
  ];
  const refusals = options.refusedServers
    .map((entry) => ({
      serverName: entry.serverName.trim(),
      reason: entry.reason.trim(),
    }))
    .filter((entry) => entry.serverName && entry.reason);

  if (refusals.length === 0) {
    return formatUnreachableGenerationServersMessage(unreachableNames);
  }
  if (unreachableNames.length === 0 && refusals.length === 1) {
    return `${LIST_TOOLS_REFUSAL_PREFIX}${refusals[0].serverName}: ${refusals[0].reason}`;
  }
  const parts: string[] = [];
  if (unreachableNames.length > 0) {
    parts.push(
      `${UNREACHABLE_SERVER_PREFIX}${formatServerList(unreachableNames)}.`,
    );
  }
  for (const refusal of refusals) {
    parts.push(
      `${LIST_TOOLS_REFUSAL_PREFIX}${refusal.serverName}: ${ensureSentence(refusal.reason)}`,
    );
  }
  if (unreachableNames.length > 0) {
    parts.push(COMBINED_DISCOVERY_SUFFIX);
  }
  return parts.join(" ");
}

export function isGenerationServerDiscoveryError(
  message: string | undefined,
): boolean {
  if (!message) return false;
  if (
    message.startsWith(LIST_TOOLS_REFUSAL_PREFIX) ||
    message.startsWith(BACKEND_LIST_TOOLS_REFUSAL_PREFIX)
  ) {
    return true;
  }
  if (!message.startsWith(UNREACHABLE_SERVER_PREFIX)) return false;
  return (
    message.endsWith(UNREACHABLE_SERVER_SUFFIX_SINGULAR) ||
    message.endsWith(UNREACHABLE_SERVER_SUFFIX_PLURAL) ||
    message.endsWith(COMBINED_DISCOVERY_SUFFIX)
  );
}
