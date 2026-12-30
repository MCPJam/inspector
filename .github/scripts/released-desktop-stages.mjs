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

// Check only for a direct renderer child at the failure instant. Never
// retrieve command lines, PIDs or window titles from the process table.
export function rendererAtFailure(child, run = spawnSync) {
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
      "(^|[[:space:]])--type=renderer([[:space:]]|$)",
    ],
    { stdio: "ignore", env: {}, timeout: 1000 },
  );
  return status === 0 ? "present" : status === 1 ? "absent" : "unknown";
}

export function directorySize(directory) {
  const size = Buffer.byteLength(directory);
  if (size < 64) return "under_64";
  if (size < 96) return "64_to_95";
  return "96_or_more";
}
