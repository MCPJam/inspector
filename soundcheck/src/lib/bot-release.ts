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
  reactions?: { name: string; users?: string[] }[];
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

function dispatchInputs(
  action: DispatchRequest["action"],
  skip = false
): DispatchRequest {
  return {
    action,
    deploy_backend_prod: action !== "none",
    deploy_webapp: action !== "none",
    deploy_mcp_production: action === "none",
    skip_verify: skip
  };
}

// Match the whole request. A quoted, conditional or negated imperative must
// never become an immediate release just because it contains the same verb.
function directReleaseRequest(text: string, botUser: string) {
  const mention = "<@" + botUser + ">";
  if (!text.startsWith(mention)) return null;
  const request = text
    .slice(mention.length)
    .trim()
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/^[,:]\s*/, "")
    .replace(/[.!?]+$/, "")
    .replace(/^(?:let'?s|let us|can you|could you|would you)\s+/, "")
    .replace(/^please\s+/, "")
    .replace(/(?:,? please| now)$/, "");
  const qualification = request.match(
    /(?:,? (?:and )?skip verification| without verification| with verification)$/
  );
  const skip = Boolean(
    qualification && qualification[0] !== " with verification"
  );
  const action = qualification
    ? request.slice(0, qualification.index)
    : request;
  if (
    /^(?:start|kick off|cut) (?:(?:a|the|our) )?(?:new |next )?release$/.test(
      action
    )
  )
    return dispatchInputs("start", skip);
  if (
    /^(?:retry|rerun|re-run) (?:the |that |this )?(?:failed )?release$/.test(
      action
    )
  )
    return dispatchInputs("publish", skip);
  if (
    !skip &&
    /^promote (?:the )?mcp(?: server)?(?: to (?:prod|production))?$/.test(
      action
    )
  )
    return dispatchInputs("none");
  return null;
}

// Osprey interprets other wording in context. The operator's reaction binds
// that interpretation to one visible operation and the specific source message.
function approvedProposal(text: string, channel: string, ts: string) {
  const [sentence, reference, ...rest] = text
    .trim()
    .split("\n")
    .filter(Boolean);
  // Slack wraps plain URLs in angle brackets when it returns message text.
  const url = reference?.replace(/^<([^<>|]+)(?:\|[^<>]+)?>$/, "$1");
  const link = url?.match(
    /^https:\/\/[a-z0-9-]+\.slack\.com\/archives\/([A-Za-z0-9]+)\/p(\d+)$/
  );
  if (rest.length || link?.[1] !== channel || link[2] !== ts.replace(".", ""))
    return null;
  switch (sentence.replace(":white_check_mark:", "✅")) {
    case "React with ✅ to start a new release with verification.":
      return dispatchInputs("start");
    case "React with ✅ to retry the release with verification.":
      return dispatchInputs("publish");
    case "React with ✅ to promote MCP to production.":
      return dispatchInputs("none");
    case "React with ✅ to start a new release and skip verification.":
      return dispatchInputs("start", true);
    case "React with ✅ to retry the release and skip verification.":
      return dispatchInputs("publish", true);
    default:
      return null;
  }
}

type Authorization =
  | { user: string; inputs: DispatchRequest }
  | { error: string; status: number };

export async function authorizeReleaseMessage(
  ts: unknown,
  settings: BotSettings,
  available: (action: DispatchRequest["action"]) => Promise<boolean>,
  callSlack = slack,
  proposalTs?: string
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
  let inputs = directReleaseRequest(m.text ?? "", settings.botUser);
  if (proposalTs !== undefined) {
    if (
      inputs ||
      !m.text?.includes("<@" + settings.botUser + ">") ||
      !/^\d{10}\.\d{6}$/.test(proposalTs) ||
      proposalTs <= ts ||
      Number(proposalTs) > Date.now() / 1000
    )
      return { status: 403, error: "Invalid release proposal." };
    const query = new URLSearchParams({
      channel: settings.channel,
      timestamp: proposalTs,
      full: "true"
    });
    const reply = await callSlack("reactions.get", settings.slackToken, query);
    const proposal = reply.message;
    const operator = m.user;
    if (
      !reply.ok ||
      reply.type !== "message" ||
      reply.channel !== settings.channel ||
      !proposal ||
      proposal.ts !== proposalTs ||
      proposal.thread_ts !== (m.thread_ts ?? ts) ||
      proposal.edited ||
      proposal.user !== settings.botUser ||
      !proposal.bot_id ||
      !proposal.reactions?.some(
        (r) => r.name === "white_check_mark" && r.users?.includes(operator)
      )
    )
      return {
        status: 403,
        error:
          "Waiting for the requesting operator to approve Osprey's proposal."
      };
    inputs = approvedProposal(proposal.text ?? "", settings.channel, ts);
  }
  if (!inputs)
    return {
      status: 403,
      error:
        "No verified release action. Clarify the intent in the thread or offer a specific release action for approval."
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
