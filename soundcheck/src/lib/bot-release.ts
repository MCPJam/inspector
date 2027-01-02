import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { Operation, Resume } from "./bot-actions";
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
  reply_count?: number;
  latest_reply?: string;
  user?: string;
  team?: string;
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
  verifiedOnly: ReadonlyMap<string, string>;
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
  | { user: string; inputs: DispatchRequest }
  | { error: string; status: number };

function isOriginalOperatorMessage(
  message: SlackMessage,
  settings: BotSettings
): message is SlackMessage & { user: string } {
  return (
    !!message.user &&
    (settings.verifiedOnly.has(message.user)
      ? settings.verifiedOnly.get(message.user) === message.team
      : settings.operators.includes(message.user)) &&
    !message.edited &&
    !message.subtype &&
    !message.bot_id &&
    !message.app_id
  );
}

export async function authorizeReleaseMessage(
  dispatch: BotDispatch,
  settings: BotSettings,
  available: (action: DispatchRequest["action"]) => Promise<boolean>,
  callSlack = slack
): Promise<Authorization> {
  const { inputs } = dispatch;
  const auth = await claimOperatorMessage(
    dispatch,
    settings,
    () => available(inputs.action),
    callSlack
  );
  return "error" in auth ? auth : { ...auth, inputs };
}

// Only the bot-authored proposal has a fixed format. The operator replies in
// their own words; the bot interprets intent, not the Slack verifier.
function releaseProposal(
  {
    runId,
    attempt,
    expectedSha
  }: Pick<Resume, "runId" | "attempt" | "expectedSha">,
  settings: BotSettings,
  thread: string,
  replies: number
) {
  const reference = createHmac("sha256", settings.slackToken)
    .update(
      [
        "resume",
        settings.channel,
        settings.botUser,
        thread,
        replies,
        runId,
        attempt,
        expectedSha
      ].join(":")
    )
    .digest("hex")
    .slice(0, 32);
  return `Resume failed jobs for Inspector release ${runId}, attempt ${attempt} at ${expectedSha.slice(0, 12)}? Reply here to confirm. Reference: ${reference}`;
}

export async function proposeRecovery(
  target: Pick<Resume, "runId" | "attempt" | "expectedSha">,
  settings: BotSettings,
  thread: string,
  callSlack = slack
) {
  const item = await callSlack(
    "reactions.get",
    settings.slackToken,
    new URLSearchParams({ channel: settings.channel, timestamp: thread })
  );
  const root = item.message;
  if (
    !item.ok ||
    item.type !== "message" ||
    item.channel !== settings.channel ||
    !root ||
    !(
      (root.user === settings.botUser && root.bot_id) ||
      (isOriginalOperatorMessage(root, settings) &&
        root.text?.includes("<@" + settings.botUser + ">"))
    ) ||
    root.ts !== thread ||
    root.edited ||
    (root.thread_ts && root.thread_ts !== thread)
  )
    throw Error("Invalid incident thread");
  return releaseProposal(target, settings, thread, root.reply_count ?? 0);
}

async function validProposal(
  settings: BotSettings,
  op: Resume,
  after: number,
  thread: string,
  root: SlackMessage,
  callSlack: typeof slack
) {
  const timestamp = op.proposalTimestamp;
  const count = root.reply_count;
  // The proposal and its answer must be the only two replies since issuance.
  if (
    !(Number(timestamp) > after) ||
    Number(timestamp) >= Number(op.ts) ||
    Number(timestamp) <= Number(thread) ||
    Date.now() / 1000 - Number(timestamp) > 600 ||
    !count ||
    !Number.isSafeInteger(count) ||
    count < 2 ||
    root.latest_reply !== op.ts
  )
    return false;
  const item = await callSlack(
    "reactions.get",
    settings.slackToken,
    new URLSearchParams({ channel: settings.channel, timestamp })
  );
  const m = item.message;
  return (
    item.ok &&
    item.type === "message" &&
    item.channel === settings.channel &&
    m?.ts === timestamp &&
    m.thread_ts === thread &&
    !m.edited &&
    !!m.bot_id &&
    m.user === settings.botUser &&
    m.text === releaseProposal(op, settings, thread, count - 2)
  );
}

type OperatorRequest = BotDispatch | Extract<Operation, { ts: string }>;

function isVerifiedDeployment(request: OperatorRequest) {
  if ("inputs" in request) {
    const inputs = request.inputs;
    return (
      (inputs.action === "start" || inputs.action === "publish") &&
      inputs.skip_verify === false &&
      inputs.deploy_mcp_production === false
    );
  }
  return (
    request.action === "deploy" &&
    (request.workflow === "webapp" || request.workflow === "backend")
  );
}

export async function claimOperatorMessage(
  request: OperatorRequest,
  settings: BotSettings,
  available: () => Promise<boolean>,
  callSlack = slack,
  proposal?: { op: Resume; after: number; verifyOnly?: boolean }
): Promise<{ user: string } | { error: string; status: number }> {
  const { ts } = request;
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
    !isOriginalOperatorMessage(m, settings)
  )
    return {
      status: 403,
      error:
        "An original message from a release operator in the configured channel is required."
    };
  if (settings.verifiedOnly.has(m.user) && !isVerifiedDeployment(request))
    return {
      status: 403,
      error: "This operator can only request verified releases and deploys."
    };
  const mention = "<@" + settings.botUser + ">";
  if (proposal && m.text !== proposal.op.confirmedReply)
    return {
      status: 403,
      error: "The verified reply differs from the confirmation."
    };
  if (proposal || !m.text?.includes(mention)) {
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
      isOriginalOperatorMessage(root, settings) &&
      root.text?.includes(mention);
    if (
      !parent.ok ||
      parent.type !== "message" ||
      parent.channel !== settings.channel ||
      !root ||
      root.ts !== parentTs ||
      root.edited ||
      !(botStartedThread || operatorAddressedBot) ||
      (proposal &&
        !(await validProposal(
          settings,
          proposal.op,
          proposal.after,
          parentTs,
          root,
          callSlack
        )))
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

  if (proposal?.verifyOnly) return { user: m.user };

  // Slack adds a given reaction once per identity and message, even across
  // concurrent requests. Keep the claim when dispatch has an uncertain outcome.
  if (Date.now() / 1000 - Number(ts) > 600)
    return { status: 403, error: "Operator request expired." };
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
  if (proposal) {
    params.set("timestamp", proposal.op.proposalTimestamp);
    const proposalClaim = await callSlack(
      "reactions.add",
      settings.slackToken,
      params
    );
    if (!proposalClaim.ok)
      return {
        status: proposalClaim.error === "already_reacted" ? 409 : 503,
        error: "Could not claim this proposal. Check Actions before retrying."
      };
  }
  return { user: m.user };
}
