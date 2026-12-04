/**
 * Slack and Discord requests through the backend's token exchange
 * (`MCPJAM_TOKEN_EXCHANGE`, `bot_link`).
 *
 * The bot's middleware has already checked the credential and found the chat
 * user's link, as it always has; that lookup still runs on every request, so
 * an unlink or a new default project takes effect at once. With the switch
 * on, the bot's credential and the chat user it names then go to the
 * backend, which checks both itself and issues the token routes send instead
 * of acting-as (`getConvexBearerForRequest` reads it from the request).
 */
import type { Context } from "hono";
import { ErrorCode } from "../routes/web/errors.js";
import {
  exchangeBotLink,
  type BotUser,
  type SubjectExchange,
} from "../services/token-exchange-subjects.js";
import { isTokenExchangeEnabled } from "../services/token-exchange.js";
import { logger } from "../utils/logger.js";
import { setRequestLocal } from "./request-local.js";

/** The bot's own answers, so a refusal reads the same as without the switch. */
export type BotLinkAnswers = {
  /** The chat account isn't linked (any more). */
  unlinked: () => Response;
  /** The backend couldn't be asked. */
  unavailable: () => Response;
};

/**
 * Exchange for the linked user's token, or answer with a refusal. `null`
 * means carry on: the token is set, or the switch is off, or the backend
 * predates `bot_link` and acting-as runs as before.
 */
export async function useBotLinkExchange(
  c: Context,
  input: {
    credential: string;
    botUser: BotUser;
    link: { workosUserId: string; organizationId: string };
    answers: BotLinkAnswers;
  },
): Promise<Response | null> {
  if (!isTokenExchangeEnabled()) return null;
  let result: SubjectExchange;
  try {
    result = await exchangeBotLink(input.credential, input.botUser, {
      externalId: input.link.workosUserId,
      organizationId: input.link.organizationId,
    });
  } catch (error) {
    logger.error("Bot-link token exchange failed", error);
    return input.answers.unavailable();
  }
  if (result.kind === "unsupported") return null;
  if (result.kind === "exchanged") {
    setRequestLocal(c, "exchangedConvexBearer", {
      token: result.value.token,
      expiresAt: result.value.expiresAt,
    });
    return null;
  }
  // The link changed between this server's lookup and the backend's.
  if (
    result.reason === "bot_user_unlinked" ||
    result.reason === "user_unknown"
  ) {
    return input.answers.unlinked();
  }
  // The backend has no value to check this bot against yet (the Slack hash is
  // new). This server has checked the credential itself, as it always has, so
  // the old path runs, until acting-as is refused, rather than locking every
  // chat user out because a deploy step was missed.
  if (result.reason === "bot_not_configured") {
    logger.warn(
      "The backend can't check this bot's credential yet; using acting-as",
      { event: "auth.bot_link_unconfigured" },
    );
    return null;
  }
  if (result.status === 403) {
    return c.json(
      {
        code: ErrorCode.FORBIDDEN,
        message: result.message ?? "This account can't act in MCPJam now.",
      },
      403,
    );
  }
  // This server accepted the credential and the backend didn't: the two
  // deployments hold different values (`SLACK_BOT_CREDENTIAL_SHA256`,
  // `DISCORD_SERVICE_TOKEN`).
  logger.warn("The backend refused a bot credential this server accepted", {
    event: "auth.bot_link_refused",
    reason: result.reason ?? null,
  });
  return c.json(
    { code: ErrorCode.UNAUTHORIZED, message: "Invalid API key" },
    401,
  );
}
