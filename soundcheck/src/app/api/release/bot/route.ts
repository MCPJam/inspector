import {
  matchesReleaseBotToken,
  authorizeReleaseMessage
} from "@/lib/bot-release";
import { performReleaseDispatch } from "@/lib/perform-release-dispatch";
import { readReleaseCard } from "@/lib/release-card-data";
import { releaseAction } from "@/lib/release-status";

export const dynamic = "force-dynamic";

function settings(request: Request) {
  if (
    !matchesReleaseBotToken(
      request.headers.get("authorization"),
      process.env.RELEASE_BOT_TOKEN_SHA256
    )
  )
    return Response.json(
      { error: "Release bot authentication required." },
      { status: 401 }
    );
  const channel = process.env.RELEASE_BOT_SLACK_CHANNEL;
  const botUser = process.env.RELEASE_BOT_SLACK_USER;
  const slackToken = process.env.RELEASE_BOT_SLACK_VERIFIER_TOKEN;
  const operators = (process.env.RELEASE_BOT_SLACK_OPERATORS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  if (
    !channel ||
    !botUser ||
    !slackToken ||
    !operators.length ||
    !process.env.GITHUB_PAT
  )
    return Response.json(
      { error: "Release bot setup is incomplete." },
      { status: 503 }
    );
  return { channel, botUser, slackToken, operators };
}

export async function GET(request: Request) {
  const config = settings(request);
  if (config instanceof Response) return config;
  const { status } = await readReleaseCard();
  return Response.json({ status: status.kind, action: releaseAction(status) });
}

export async function POST(request: Request) {
  const config = settings(request);
  if (config instanceof Response) return config;
  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  if (
    !body ||
    Object.keys(body).some((k) => k !== "ts" && k !== "proposalTs") ||
    (body.proposalTs !== undefined && typeof body.proposalTs !== "string") ||
    typeof body.ts !== "string"
  )
    return Response.json(
      {
        error:
          "Send the original Slack timestamp and optionally the approved proposal timestamp."
      },
      { status: 400 }
    );
  const auth = await authorizeReleaseMessage(
    body.ts,
    config,
    async (action) =>
      action === "none" ||
      action === releaseAction((await readReleaseCard()).status),
    undefined,
    body.proposalTs
  ).catch(() => ({
    status: 503,
    error:
      "Release request verification unavailable. Check Slack and Actions before retrying."
  }));
  if ("error" in auth)
    return Response.json({ error: auth.error }, { status: auth.status });
  return performReleaseDispatch(auth.inputs, "Release bot", {
    slack_user: auth.user,
    slack_channel: config.channel,
    slack_ts: body.ts,
    slack_proposal_ts: body.proposalTs
  });
}
