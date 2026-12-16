import { decodeJwt } from "jose";
import { HOSTED_MODE } from "../config";
import { serverRolloutAnswer } from "./analytics";

export function sharedInterfaceEnabled(trustedBearer: string): Promise<boolean> {
  return rolloutEnabled("shared-client-interface", trustedBearer);
}

export function sharedInterfaceAppsEnabled(trustedBearer: string): Promise<boolean> {
  return rolloutEnabled("plugin-extensions-enabled", trustedBearer);
}

async function rolloutEnabled(flag: string, trustedBearer: string): Promise<boolean> {
  let subject: string | undefined;
  try {
    subject = decodeJwt(trustedBearer.replace(/^Bearer /i, "")).sub;
  } catch {
    return false;
  }
  return !!subject && (await serverRolloutAnswer(
    flag,
    subject,
    { deployment: HOSTED_MODE ? "hosted" : "self_hosted" },
  )) === true;
}
