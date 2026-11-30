import { decodeJwt } from "jose";
import { HOSTED_MODE } from "../config";
import { serverRolloutAnswer } from "./analytics";

export async function sharedInterfaceEnabled(trustedBearer: string): Promise<boolean> {
  let subject: string | undefined;
  try {
    subject = decodeJwt(trustedBearer.replace(/^Bearer /i, "")).sub;
  } catch {
    return false;
  }
  return !!subject && (await serverRolloutAnswer(
    "shared-client-interface",
    subject,
    { deployment: HOSTED_MODE ? "hosted" : "self_hosted" },
  )) === true;
}
