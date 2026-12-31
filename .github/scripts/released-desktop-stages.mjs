// Hints only. A renderer could emit matching text. No marker can pass the
// check or prove that a dialog was visible, the renderer mounted, or why it failed.
import { spawnSync } from "node:child_process";

const markers = [
  ["MCPJam Electron app ready", "main_ready"],
  ["Failed to initialize app:", "main_init_error"],
  ["Failed to show startup failure dialog", "dialog_error"],
  ["[main] uncaught exception", "main_exception"],
  ["[main] unhandled rejection", "main_rejection"],
  ["Failed to load URL:", "navigation_error"],
  ["Unable to load preload script:", "preload_error"],
  ["ERR_CONNECTION_REFUSED", "connection_refused"],
  ["errSecInteractionNotAllowed", "keychain_interaction_denied"],
  ["SecKeychainFindGenericPassword failed", "keychain_lookup_failed"],
  ["Keychain lookup failed", "keychain_lookup_failed"],
  ["Keychain add failed", "keychain_add_failed"],
  ["SingletonSocket", "singleton_socket"],
  ["ENAMETOOLONG", "path_too_long"],
  ["Address too long", "address_too_long"],
  ["GPU process exited unexpectedly", "gpu_exit"],
];

// Incremental prefix matching keeps just a numeric offset, even when an
// error spans chunks or a line contains a session token and no newline.
function matcher([text, label]) {
  const prefix = new Uint8Array(text.length);
  for (let i = 1, j = 0; i < text.length; i++) {
    while (j && text[j] !== text[i]) j = prefix[j - 1];
    if (text[j] === text[i]) j++;
    prefix[i] = j;
  }
  let matched = 0;
  return (byte) => {
    while (matched && text.charCodeAt(matched) !== byte)
      matched = prefix[matched - 1];
    if (text.charCodeAt(matched) === byte) matched++;
    if (matched === text.length) {
      matched = prefix[matched - 1];
      return label;
    }
  };
}

export function stageReader(stream) {
  const matchers = markers.map(matcher);
  const hints = new Set();
  // Continue draining the pipe after the scan budget to avoid blocking Electron.
  let remaining = 256 * 1024;
  stream.on("data", (bytes) => {
    if (bytes.length > remaining) hints.add("scan_limit");
    const limit = Math.min(bytes.length, remaining);
    remaining -= limit;
    for (let i = 0; i < limit; i++) {
      for (const match of matchers) {
        const label = match(bytes[i]);
        if (label) hints.add(label);
      }
    }
  });
  stream.on("error", () => hints.add("pipe_error"));
  return () => [...hints];
}

// Check only for direct children at the failure instant. Never retrieve
// command lines, PIDs or window titles from the process table.
function helperAtFailure(child, flag, run) {
  if (
    child.exitCode !== null ||
    child.signalCode !== null ||
    !Number.isSafeInteger(child.pid) ||
    child.pid <= 0
  )
    return "unknown";
  const { status } = run(
    "/usr/bin/pgrep",
    [
      "-P",
      String(child.pid),
      "-f",
      "(^|[[:space:]])" + flag + "([[:space:]]|$)",
    ],
    { stdio: "ignore", env: {}, timeout: 1000 },
  );
  return status === 0 ? "present" : status === 1 ? "absent" : "unknown";
}

export function rendererAtFailure(child, run = spawnSync) {
  return helperAtFailure(child, "--type=renderer", run);
}

// Chromium may also run networking in-process. An absent helper alone
// cannot tell us whether a navigation reached the embedded server.
export function networkHelperAtFailure(child, run = spawnSync) {
  return helperAtFailure(
    child,
    "--utility-sub-type=network[.]mojom[.]NetworkService",
    run,
  );
}

export function directorySize(directory) {
  const size = Buffer.byteLength(directory);
  if (size < 64) return "under_64";
  if (size < 96) return "64_to_95";
  return "96_or_more";
}

// A transport timeout or malformed response can follow valid inactive samples.
// Only the poller's own deadline warrants the additional Mac diagnostics.
export class RendererSubscriptionTimeout extends Error {}

export function shouldInspectBlankStartup(stage, subscription, child, error) {
  return (
    error instanceof RendererSubscriptionTimeout &&
    stage === "scope_blank" &&
    subscription === "never_active" &&
    child.exitCode === null &&
    child.signalCode === null
  );
}

// HEAD exercises the packaged document route without reading its HTML. The
// renderer may still be waiting on Chromium even if Node gets the headers.
async function documentHead(port, request) {
  try {
    const response = await request("http://127.0.0.1:" + port + "/", {
      method: "HEAD",
      credentials: "omit",
      redirect: "manual",
      signal: AbortSignal.timeout(2500),
    });
    if (response.status === 200) {
      const type = response.headers.get("content-type")?.split(";")[0];
      return type?.trim().toLowerCase() === "text/html" ? "html" : "other_type";
    }
    if (response.status >= 500) return "server_error";
    if (response.status >= 400) return "client_error";
    if (response.status >= 300) return "redirect";
    return "other_status";
  } catch {
    return "unavailable";
  }
}

// Status of the default file keychain only. No item lookup, prompt, unlock,
// or settings change. An unlocked keychain does not prove app-specific access.
const statusScript = `
import Security
import Darwin
var flags: SecKeychainStatus = 0
guard SecKeychainSetUserInteractionAllowed(false) == errSecSuccess else { exit(1) }
switch SecKeychainGetStatus(nil, &flags) {
case errSecSuccess: exit(flags & kSecUnlockStateStatus != 0 ? 10 : 11)
case errSecNoSuchKeychain, errSecNoDefaultKeychain: exit(12)
default: exit(1)
}
`;

export async function macStartupHints(
  port,
  home,
  request = fetch,
  run = spawnSync,
) {
  const document = await documentHead(port, request);
  const { status } = run("/usr/bin/swift", ["-e", statusScript], {
    env: { HOME: home },
    stdio: "ignore",
    timeout: 30000,
    killSignal: "SIGKILL",
  });
  return {
    documentHead: document,
    defaultKeychain:
      { 10: "unlocked", 11: "locked", 12: "missing" }[status] ?? "unknown",
  };
}
