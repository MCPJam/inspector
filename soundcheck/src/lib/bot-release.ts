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
  thread_ts?: string;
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

interface BotDispatch {
  ts: string;
  inputs: DispatchRequest;
}

export function parseBotDispatch(body: unknown): BotDispatch | null {
  if (
    !body ||
    typeof body !== "object" ||
    Object.keys(body).some(
      (key) => !["ts", "action", "skipVerification"].includes(key)
    ) ||
    !("ts" in body) ||
    typeof body.ts !== "string" ||
    !/^\d{10}\.\d{6}$/.test(body.ts) ||
    !("action" in body)
  )
    return null;
  const { ts, action } = body;
  if (action !== "start" && action !== "retry" && action !== "promote")
    return null;
  const skip = "skipVerification" in body ? body.skipVerification : false;
  if (typeof skip !== "boolean" || (skip && action === "promote")) return null;
  const workflowAction = {
    start: "start",
    retry: "publish",
    promote: "none"
  } as const;
  const promote = action === "promote";
  const inputs: DispatchRequest = {
    action: workflowAction[action],
    deploy_backend_prod: !promote,
    deploy_webapp: !promote,
    deploy_mcp_production: promote,
    skip_verify: skip
  };
  return { ts, inputs };
}

type Authorization =
  { user: string; inputs: DispatchRequest } | { error: string; status: number };

function isOriginalOperatorMessage(
  message: SlackMessage,
  operators: string[]
): message is SlackMessage & { user: string } {
  return (
    !!message.user &&
    operators.includes(message.user) &&
    !message.edited &&
    !message.subtype &&
    !message.bot_id &&
    !message.app_id
  );
}

export async function authorizeReleaseMessage(
  { ts, inputs }: BotDispatch,
  settings: BotSettings,
  available: (action: DispatchRequest["action"]) => Promise<boolean>,
  callSlack = slack
): Promise<Authorization> {
  const auth = await claimOperatorMessage(
    ts,
    settings,
    () => available(inputs.action),
    callSlack
  );
  return "error" in auth ? auth : { ...auth, inputs };
}

export async function claimOperatorMessage(
  ts: string,
  settings: BotSettings,
  available: () => Promise<boolean>,
  callSlack = slack
): Promise<{ user: string } | { error: string; status: number }> {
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
    !isOriginalOperatorMessage(m, settings.operators)
  )
    return {
      status: 403,
      error:
        "An original message from a release operator in the configured channel is required."
    };
  const mention = "<@" + settings.botUser + ">";
  if (!m.text?.includes(mention)) {
    // Slack replies can address the bot through the thread without repeating its mention.
    const parentTs = m.thread_ts;
    if (!parentTs || parentTs === ts)
      return {
        status: 403,
        error: "The request must be addressed to the release bot."
      };
    const parent = await callSlack(
      "reactions.get",
      settings.slackToken,
      new URLSearchParams({ channel: settings.channel, timestamp: parentTs })
    );
    const root = parent.message;
    const botStartedThread = root?.user === settings.botUser && root.bot_id;
    const operatorAddressedBot =
      root &&
      isOriginalOperatorMessage(root, settings.operators) &&
      root.text?.includes(mention);
    if (
      !parent.ok ||
      parent.type !== "message" ||
      parent.channel !== settings.channel ||
      !root ||
      root.ts !== parentTs ||
      root.edited ||
      !(botStartedThread || operatorAddressedBot)
    ) {
      return {
        status: 403,
        error: "This thread is not addressed to the release bot."
      };
    }
  }
  if (!(await available()))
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
  return { user: m.user };
}
