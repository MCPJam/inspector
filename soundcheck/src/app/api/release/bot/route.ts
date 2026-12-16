import { botGitHub } from "@/lib/github";
import {
  blockers,
  isWorkflow,
  listJobs,
  listRuns,
  matchesRun,
  parseOperation,
  prepareOperation,
  workflows
} from "@/lib/bot-actions";
import { deployTimings, supportsTiming } from "@/lib/deploy-timings";
import {
  matchesReleaseBotToken,
  parseBotDispatch,
  claimOperatorMessage,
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
  const query = new URL(request.url).searchParams;
  if (query.size)
    return diagnostics(query).catch(() =>
      Response.json(
        { error: "Incomplete release data. Check GitHub Actions." },
        { status: 503 }
      )
    );
  const { status } = await readReleaseCard();
  return Response.json({ status: status.kind, action: releaseAction(status) });
}

async function diagnostics(q: URLSearchParams) {
  const invalid = () =>
    Response.json(
      { error: "Invalid workflow, run or query." },
      { status: 400 }
    );
  const workflow = q.get("workflow");
  const id = q.get("runId");
  if (!isWorkflow(workflow) || q.size !== (id === null ? 2 : 3))
    return invalid();
  if (
    q.get("action") === "timings" &&
    id === null &&
    supportsTiming(workflow)
  ) {
    const runs = await listRuns(
      botGitHub,
      workflow,
      "per_page=30&status=success&event=" + workflows[workflow][2]
    );
    const data = await deployTimings(
      workflow,
      runs.filter((r) => matchesRun(workflow, r)),
      (id) => listJobs(botGitHub, workflow, id)
    );
    return Response.json(data);
  }
  if (
    q.get("action") !== "blockers" ||
    (id !== null &&
      (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))))
  )
    return invalid();
  const result = await blockers(
    botGitHub,
    workflow,
    id ? Number(id) : undefined
  );
  if (!result) return invalid();
  const live =
    workflow === "release" ? (await readReleaseCard()).live : undefined;
  return Response.json({ ...result, live });
}

const pending = new Set<string>();

export async function POST(request: Request) {
  const config = settings(request);
  if (config instanceof Response) return config;
  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const op = parseOperation(body);
  if (op) {
    const key =
      op.workflow + ":" + (op.action === "deploy" ? op.expectedSha : op.runId);
    if (pending.has(key))
      return Response.json({ error: "Request in progress." }, { status: 409 });
    pending.add(key);
    const audit = {
      event: "soundcheck.release.recovery",
      dispatch_id: crypto.randomUUID(),
      ...op
    };
    try {
      let command: Awaited<ReturnType<typeof prepareOperation>> = null;
      let user = "automatic";
      if (op.action !== "rerun") {
        const auth = await claimOperatorMessage(op.ts, config, async () => {
          command = await prepareOperation(botGitHub, op);
          return !!command;
        });
        if ("error" in auth)
          return Response.json({ error: auth.error }, { status: auth.status });
        user = auth.user;
      } else {
        command = await prepareOperation(botGitHub, op);
      }
      if (!command)
        return Response.json(
          { error: "Run is not eligible for automatic recovery." },
          { status: 409 }
        );
      console.info(JSON.stringify({ ...audit, user, state: "attempt" }));
      await botGitHub(command.path, command.body);
      console.info(JSON.stringify({ ...audit, user, state: "accepted" }));
      return Response.json({
        ok: true,
        message:
          "GitHub accepted " +
          op.action +
          " for " +
          op.workflow +
          ". Check Actions for completion.",
        ...op
      });
    } catch {
      console.error(JSON.stringify({ ...audit, state: "unconfirmed" }));
      return Response.json(
        { error: "No confirmed receipt. Check Actions before retrying." },
        { status: 503 }
      );
    } finally {
      pending.delete(key);
    }
  }
  const dispatch = parseBotDispatch(body);
  if (!dispatch)
    return Response.json(
      {
        error:
          "Expected an original Slack timestamp, a release action and optional skipVerification."
      },
      { status: 400 }
    );
  const auth = await authorizeReleaseMessage(
    dispatch,
    config,
    async (action) =>
      action === "none" ||
      action === releaseAction((await readReleaseCard()).status)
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
    slack_ts: dispatch.ts
  });
}
