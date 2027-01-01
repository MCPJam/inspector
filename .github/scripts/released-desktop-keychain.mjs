import { join } from "node:path";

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
let file = home + "/release-test.keychain-db"

func usable(_ key: SecKeychain) -> Bool {
  var status: SecKeychainStatus = 0
  let required = kSecUnlockStateStatus | kSecReadPermStatus | kSecWritePermStatus
  return SecKeychainGetStatus(key, &status) == errSecSuccess && status & required == required
}

func matches(_ key: SecKeychain) -> Bool {
  var buffer = [CChar](repeating: 0, count: Int(PATH_MAX))
  var count = UInt32(buffer.count)
  guard SecKeychainGetPath(key, &count, &buffer) == errSecSuccess else { return false }
  return String(cString: buffer) == file
}

var current: SecKeychain?
let lookup = SecKeychainCopyDefault(&current)
if mode == "verify" {
  guard lookup == errSecSuccess, let key = current, matches(key), usable(key) else { exit(1) }
  exit(0)
}
guard mode == "prepare" else { exit(1) }
if lookup == errSecSuccess, let key = current {
  exit(usable(key) ? 10 : 11)
}
// A locked keychain or a reference to a missing file is not an absent default.
guard lookup == errSecNoDefaultKeychain, current == nil else { exit(12) }
var created: SecKeychain?
let password = UUID().uuidString + UUID().uuidString
let result = password.withCString {
  SecKeychainCreate(file, UInt32(password.utf8.count), $0, false, nil, &created)
}
guard result == errSecSuccess, let fixture = created else { exit(13) }
var selected: SecKeychain?
let status = SecKeychainCopyDefault(&selected)
let automatic = status == errSecSuccess && selected.map(matches) == true
let installed = automatic || (status == errSecNoDefaultKeychain && SecKeychainSetDefault(fixture) == errSecSuccess)
guard installed && matches(fixture) && usable(fixture) else {
  guard SecKeychainDelete(fixture) == errSecSuccess else { exit(15) }
  exit(14)
}
exit(0)
`;

export function prepareKeychain(home, run, stat) {
  const file = join(home, "release-test.keychain-db");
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
      14: "default check failed",
      15: "setup cleanup failed",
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
  let verified = false;
  try {
    verified = invoke("verify") === 0;
  } catch {
    // Never include the tool exception, arguments or output in workflow logs.
    verified = false;
  }
  if (!verified) {
    close();
    throw new Error("Runner keychain not visible in a fresh process");
  }
  return { state: "temporary", close };
}
