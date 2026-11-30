import { setTimeout as delay } from "node:timers/promises";
import { resolveCliVersion } from "./cli-version.mjs";

/** Allow npm propagation, without ever smoking a release before the publish. */
export async function resolveSmokeCliVersion(
  selector,
  publishedVersion,
  resolve = resolveCliVersion,
  wait = delay,
) {
  const verifyPublication =
    publishedVersion && publishedVersion.split(".")[0] === selector;
  for (let attempt = 0; attempt < 6; attempt++) {
    const resolved = await resolve(selector);
    if (!verifyPublication || resolved === publishedVersion) return resolved;
    if (attempt < 5) await wait(5000);
  }
  throw new Error(
    "The published CLI is not the registry's current release in this major after six checks. Retry the release smoke after checking npm publication.",
  );
}
