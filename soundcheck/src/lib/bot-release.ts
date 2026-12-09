import { createHash, timingSafeEqual } from "node:crypto";
import type { DispatchRequest } from "./dispatch-client";

export function matchesReleaseBotToken(header: string | null, hash?: string) {
  if (
    !hash ||
    !/^[a-f0-9]{64}$/.test(hash) ||
    !header ||
    !/^Bearer [a-f0-9]{64}$/.test(header)
  )
    return false;
  const actual = createHash("sha256").update(header.slice(7)).digest();
  return timingSafeEqual(actual, Buffer.from(hash, "hex"));
}

interface SlackMessage {
  user?: string;
  ts?: string;
  text?: string;
  edited?: unknown;
  bot_id?: string;
  app_id?: string;
  subtype?: string;
}

type SlackResult = {
  ok: boolean;
  type?: string;
  channel?: string;
  message?: SlackMessage;
  error?: string;
};

export interface BotSettings {
  channel: string;
  botUser: string;
  operators: string[];
  slackToken: string;
}

async function slack(
  method: "reactions.get" | "reactions.add",
  token: string,
  params: URLSearchParams
): Promise<SlackResult> {
  const url = new URL("https://slack.com/api/" + method);
  const get = method === "reactions.get";
  if (get) url.search = params.toString();
  const res = await fetch(url, {
    method: get ? "GET" : "POST",
    body: get ? undefined : params,
    headers: { Authorization: "Bearer " + token },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10_000)
  });
  if (!res.ok) throw new Error("Slack verification unavailable");
  return res.json();
}

function actionFromMessage(text: string, botUser: string): DispatchRequest | null {
  const mention = "<@" + botUser + "> ";
  if (!text.startsWith(mention)) return null;
  const command = text.slice(mention.length).trim().toLowerCase();
  const match =
    /^(start release|retry release|promote mcp)( skip verification)?$/.exec(
      command
    );
  if (!match) return null;
  const promote = match[1] === "promote mcp";
  if (promote && match[2]) return null;
  return {
    action: promote
      ? "none"
      : match[1] === "start release"
        ? "start"
        : "publish",
    deploy_backend_prod: !promote,
    deploy_webapp: !promote,
    deploy_mcp_production: promote,
    skip_verify: Boolean(match[2])
  };
}

type Authorization =
  | { user: string; inputs: DispatchRequest }
  | { error: string; status: number };

export async function authorizeReleaseMessage(
  ts: unknown,
  settings: BotSettings,
  available: (action: DispatchRequest["action"]) => Promise<boolean>,
  callSlack = slack
): Promise<Authorization> {
  if (typeof ts !== "string" || !/^\d{10}\.\d{6}$/.test(ts))
    return {
      status: 400,
      error: "Expected the timestamp of the original Slack message."
    };
  const age = Date.now() / 1000 - Number(ts);
  if (age < 0 || age > 600)
    return {
      status: 403,
      error: "Request a release with a fresh Slack message."
    };
  const params = new URLSearchParams({
    channel: settings.channel,
    timestamp: ts
  });
  const item = await callSlack("reactions.get", settings.slackToken, params);
  const m = item.message;
  if (
    !item.ok ||
    item.type !== "message" ||
    item.channel !== settings.channel ||
    !m ||
    m.ts !== ts ||
    m.edited ||
    m.subtype ||
    m.bot_id ||
    m.app_id ||
    !m.user ||
    !settings.operators.includes(m.user)
  )
    return {
      status: 403,
      error:
        "An original message from a release operator in the configured channel is required."
    };
  const inputs = actionFromMessage(m.text ?? "", settings.botUser);
  if (!inputs)
    return {
      status: 403,
      error:
        "The original message must mention the release bot and name one release command."
    };
  if (!(await available(inputs.action)))
    return {
      status: 409,
      error: "Soundcheck does not currently offer that release action."
    };

  // Slack adds a given reaction once per identity and message, even across
  // concurrent requests. Keep the claim when dispatch has an uncertain outcome.
  params.set("name", "ticket");
  const claim = await callSlack("reactions.add", settings.slackToken, params);
  if (!claim.ok)
    return claim.error === "already_reacted"
      ? {
          status: 409,
          error:
            "This request was already claimed. Check Actions for its outcome."
        }
      : { status: 503, error: "Could not claim the release request in Slack." };
  return { user: m.user, inputs };
}
