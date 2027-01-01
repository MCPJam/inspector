import { setTimeout as delay } from "node:timers/promises";

export async function checkLoginLog(
  readLogs: () => Promise<string[]>,
  platform: NodeJS.Platform,
  report: (line: string) => void,
): Promise<string[]> {
  const started = performance.now();
  const failures: string[] = [];
  let browser = false;
  let rejected = false;
  // On Windows the CLI can flush its rejection after the turn ends.
  for (const wait of platform === "win32" ? [0, 100, 400, 1000] : [0]) {
    if (wait) await delay(wait);
    let logs: string[];
    try {
      logs = await readLogs();
    } catch {
      // Filesystem errors may contain session paths. Keep them out of CI.
      report(
        `login-log elapsedMs=${Math.round(performance.now() - started)} readError=true`,
      );
      failures.push("could not read the CLI login logs");
      break;
    }
    rejected = logs.some((log) =>
      log.includes("login check result: false"),
    );
    browser ||= logs.some((log) =>
      /Browser opened for login|Waiting for login result/.test(log),
    );
    if (platform === "win32") {
      const bytes = logs.reduce(
        (total, log) => total + Buffer.byteLength(log),
        0,
      );
      report(
        `login-log elapsedMs=${Math.round(performance.now() - started)} files=${logs.length} bytes=${bytes} rejected=${rejected} browser=${browser}`,
      );
    }
    if (rejected) break;
  }
  if (!rejected && failures.length === 0)
    failures.push("the CLI log lacked the login rejection");
  if (browser) failures.push("the CLI opened a browser to sign in");
  return failures;
}
