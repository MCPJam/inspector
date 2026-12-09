import {
  readAppMessageAtTurn,
  type AppMessageAtTurn,
} from "@/shared/app-message-at-turn";
import { ErrorCode, WebRouteError } from "../../routes/web/errors.js";

/**
 * The App a Playground turn says it was started by (`body.appMessageAtTurn`),
 * checked at the route boundary like `body.eventAtTurn`: a malformed one is a
 * 400 before the turn runs. The Playground never sends one that fails the
 * same check, so a chat never breaks on it.
 */
export function appMessageAtTurnFromBody(
  input: unknown,
): AppMessageAtTurn | undefined {
  if (input === undefined || input === null) return undefined;
  const record = readAppMessageAtTurn(input);
  if (!record) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "appMessageAtTurn needs a toolCallId, and a toolName and serverId when given, each 1 to 256 characters.",
    );
  }
  return record;
}
