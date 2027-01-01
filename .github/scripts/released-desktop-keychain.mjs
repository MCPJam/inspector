import { join } from "node:path";

const relativeFile = "Library/Keychains/login.keychain-db";
const failures = {
  20: "missing_default",
  21: "lookup_failed",
  22: "path_unreadable",
  23: "different_default",
  24: "status_failed",
  25: "locked",
  26: "permission_missing",
};

// This is only called by the manual, GitHub-hosted Mac check. A default file
// keychain belongs to the runner user, not to HOME. Don't change an existing
// one. The password for the new empty fixture never leaves Security's caller.
export const fixtureSource = `
import Foundation
import Security
import Darwin

let env = ProcessInfo.processInfo.environment
guard let home = env["HOME"], let mode = env["PHASE"],
      SecKeychainSetUserInteractionAllowed(false) == errSecSuccess else { exit(1) }
let file = home + "/${relativeFile}"

func accessStatus(_ key: SecKeychain) -> Int32 {
  var status: SecKeychainStatus = 0
  guard SecKeychainGetStatus(key, &status) == errSecSuccess else { return 24 }
  guard status & kSecUnlockStateStatus != 0 else { return 25 }
  let required = kSecReadPermStatus | kSecWritePermStatus
  return status & required == required ? 0 : 26
}

func pathStatus(_ key: SecKeychain) -> Int32 {
  var buffer = [CChar](repeating: 0, count: Int(PATH_MAX))
  var count = UInt32(buffer.count)
  guard SecKeychainGetPath(key, &count, &buffer) == errSecSuccess else { return 22 }
  return String(cString: buffer) == file ? 0 : 23
}

func defaultStatus() -> Int32 {
  var current: SecKeychain?
  let lookup = SecKeychainCopyDefault(&current)
  if lookup == errSecNoDefaultKeychain && current == nil { return 20 }
  guard lookup == errSecSuccess, let key = current else { return 21 }
  let path = pathStatus(key)
  return path == 0 ? accessStatus(key) : path
}

if mode == "verify" { exit(defaultStatus()) }
guard mode == "prepare" else { exit(1) }
var current: SecKeychain?
let lookup = SecKeychainCopyDefault(&current)
if lookup == errSecSuccess, let key = current {
  exit(accessStatus(key) == 0 ? 10 : 11)
}
// A locked keychain or a reference to a missing file is not an absent default.
guard lookup == errSecNoDefaultKeychain, current == nil else { exit(12) }
var created: SecKeychain?
let password = UUID().uuidString + UUID().uuidString
let result = password.withCString {
  SecKeychainCreate(file, UInt32(password.utf8.count), $0, false, nil, &created)
}
guard result == errSecSuccess, let fixture = created else { exit(13) }
let createdPath = pathStatus(fixture)
let status = createdPath == 0 ? defaultStatus() : createdPath
guard status == 0 else {
  guard SecKeychainDelete(fixture) == errSecSuccess else { exit(15) }
  exit(status)
}
exit(0)
`;

export function prepareKeychain(home, run, stat, mkdir) {
  // Give both processes the conventional layout in the fresh, private HOME.
  // Exclusive creation rejects any existing directory or symlink. Never
  // replace the runner user's default or change its search list.
  for (const dir of ["Library", "Library/Preferences", "Library/Keychains"])
    mkdir(join(home, dir), { mode: 0o700 });
  const file = join(home, relativeFile);
  const invoke = (phase) =>
    run("/usr/bin/swift", ["-e", fixtureSource], {
      env: { HOME: home, PHASE: phase },
      stdio: "ignore",
      timeout: 60000,
      killSignal: "SIGKILL",
    }).status;
  const status = invoke("prepare");
  if (status === 10) return { state: "existing", close() {} };
  if (status !== 0) {
    const reason = {
      11: "existing default unavailable",
      12: "default status not confirmed",
      13: "creation failed",
      15: "setup cleanup failed",
      ...failures,
    }[status];
    throw new Error("Mac runner keychain: " + (reason ?? "setup failed"));
  }
  const original = stat(file);
  if (!original.isFile()) throw new Error("Unexpected runner keychain file");
  function close() {
    const current = stat(file);
    if (
      !current.isFile() ||
      original.dev !== current.dev ||
      original.ino !== current.ino
    )
      throw new Error("Runner keychain file changed");
    const removal = run("/usr/bin/security", ["delete-keychain", file], {
      env: { HOME: home },
      stdio: "ignore",
      timeout: 10000,
      killSignal: "SIGKILL",
    });
    if (removal.status !== 0) throw new Error("Runner keychain cleanup failed");
  }
  // The app is another process. Check what it will see in its own environment.
  let verification;
  try {
    verification = invoke("verify");
  } catch {
    // Never include the tool exception, arguments or output in workflow logs.
    verification = null;
  }
  if (verification !== 0) {
    close();
    const reason = failures[verification] ?? "verify_failed";
    throw new Error("Runner keychain fresh process: " + reason);
  }
  return { state: "temporary", close };
}
