/**
 * A client that runs a real agent in the app (Claude Code, Codex, OpenCode)
 * runs it on this machine in `mcpjam test`, or the run stops before it
 * starts, with the reason and the two fixes: set the client up here, or run
 * the suite in MCPJam's cloud. It is never emulated in its place.
 *
 * What a run needs, checked here in the order a person fixes it:
 *
 *   - an engine that can run it (`checkLocalHarness` on the engine module);
 *   - a signed-in person: the owner authorized this machine for their own
 *     account, and an API key has no person behind it;
 *   - MCPJam models: the agent's model calls go through MCPJam's model proxy
 *     on the run's project lease, as they do in the app;
 *   - the engine's own checks: this machine and platform, Git, and the
 *     owner's setup for this project in the app's Playground.
 */

import { PlatformApiClient } from "../platform/client.js";
import { backendFetch } from "../deployment/address.js";
import {
  MCPJAM_PROXY_PLACEHOLDER_ORIGIN,
  resolveMcpjamBaseUrl,
  type McpjamModelLeaseScope,
} from "../mcpjam-model-lease.js";
import type {
  SuiteFileLocalHarness,
  SuiteFileLocalHarnessCheck,
} from "./case-engine.js";
import { refusal } from "./errors.js";
import { setupStep } from "./deadline.js";
import type { ClientPlan } from "./project-client.js";
import type { McpjamInferenceConnection } from "./types.js";

/** The engine's check (`@mcpjam/inspector/eval-engine`'s `checkLocalHarness`). */
export type LocalHarnessChecker = (args: {
  harness: string;
  projectId: string;
  subject: string;
  email?: string;
}) => Promise<SuiteFileLocalHarnessCheck>;

/** A plan whose client's real agent runs here: who for, and on which project. */
export type LocalHarnessPlan = ClientPlan & {
  localHarness?: Omit<SuiteFileLocalHarness, "modelFetch">;
};

const DISPLAY: Record<string, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
};

function fixes(name: string): string {
  return (
    `To run it, set ${name} up on this machine for this project in the MCPJam app's Playground, ` +
    "or run the suite in MCPJam's cloud with `mcpjam cloud eval run --file <file>`."
  );
}

function refuse(summary: string, category: "usage" | "unsupported" | "credentials") {
  return refusal({
    code: "TARGET_UNSUPPORTED",
    phase: "setup",
    category,
    summary,
    problems: [],
  });
}

/** The `sub` of a CLI login's session token; nothing for an API key. */
function sessionSubject(token: string): string | undefined {
  const parts = token.split(".");
  if (parts.length !== 3) return undefined;
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1]!, "base64url").toString("utf8")
    ) as { sub?: unknown };
    return typeof payload.sub === "string" && payload.sub ? payload.sub : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The plan with the member and project the client's agent runs for, or a
 * refusal. Called before the run starts, only for a client that has one.
 */
export async function withLocalHarness(
  plan: ClientPlan,
  args: {
    harness: string;
    check: LocalHarnessChecker | undefined;
    connection: McpjamInferenceConnection;
    signal: AbortSignal;
    warnings: string[];
  }
): Promise<LocalHarnessPlan> {
  const name = DISPLAY[args.harness] ?? args.harness;
  const client = plan.client?.name ?? name;
  if (!args.check) {
    throw refuse(
      `The client "${client}" runs ${name}, and this @mcpjam/inspector can't run it on this machine. Update @mcpjam/cli, or run the suite in MCPJam's cloud with \`mcpjam cloud eval run --file <file>\`.`,
      "unsupported"
    );
  }
  const subject = sessionSubject(await args.connection.getAuth());
  if (!subject) {
    throw refuse(
      `The client "${client}" runs ${name} on this machine for the person who set it up, and an API key has no person behind it. Run \`mcpjam cloud login\` and run again without MCPJAM_API_KEY, or run the suite in MCPJam's cloud with \`mcpjam cloud eval run --file <file>\`.`,
      "credentials"
    );
  }
  const ownKey = plan.cases.find((entry) => entry.model.rail !== "mcpjam");
  if (ownKey) {
    throw refuse(
      `The client "${client}" runs ${name}, whose model calls go through MCPJam, and case "${ownKey.testCase.id}" runs ${ownKey.model.effectiveModel} on your own ${ownKey.model.provider} key. Run with \`--inference mcpjam\`.`,
      "usage"
    );
  }
  const api = new PlatformApiClient({
    baseUrl: `${args.connection.baseUrl}/api/v1`,
    getAuth: args.connection.getAuth,
    fetch: backendFetch(),
    ...(args.connection.headers
      ? { extraHeaders: { ...args.connection.headers } }
      : {}),
  });
  const check = args.check;
  const projectId = args.connection.projectId;
  // Inside the run's setup deadline, as the client read is: a slow read or
  // check ends setup with a timeout, and a cancel lands at once.
  const { email, checked } = await setupStep(
    `Checking that ${name} can run on this machine`,
    plan.settings.setupTimeoutMs,
    args.signal,
    async (signal) => {
      // The rollout is read with the member's email, as the app reads it. A
      // failed read stops here: without the email, the check could refuse
      // for the wrong reason.
      const me = await api.getMe({ signal }).catch((error: unknown) => {
        if (signal.aborted) throw error;
        throw refusal({
          code: "PLATFORM_UNAVAILABLE",
          phase: "setup",
          category: "setup",
          summary: `Couldn't read who is signed in, to check that ${name} can run on this machine: ${error instanceof Error ? error.message : String(error)}`,
          problems: [],
          cause: error,
        });
      });
      const email = me.email || undefined;
      const checked = await check({
        harness: args.harness,
        projectId,
        subject,
        ...(email ? { email } : {}),
      });
      return { email, checked };
    }
  );
  if (!checked.ok) {
    throw refuse(
      `The client "${client}" runs ${name}, which can't run here: ${checked.message} ${fixes(name)}`,
      "unsupported"
    );
  }
  return {
    ...withLocalInstructions(plan, name, args.warnings),
    localHarness: { projectId, subject, ...(email ? { email } : {}) },
  };
}

/**
 * The agent runs commands as this person, without asking, so what it is told
 * to do comes from this machine: the suite file. The client's saved system
 * prompt is an edit any project admin can make between two runs, which the
 * person's setup in the app never agreed to, so it is left out and said.
 */
function withLocalInstructions(plan: ClientPlan, name: string, warnings: string[]): ClientPlan {
  const saved = plan.client?.json.systemPrompt;
  if (!plan.client || plan.settings.systemPrompt !== undefined) return plan;
  if (typeof saved !== "string" || saved.trim() === "") return plan;
  const json = { ...plan.client.json };
  delete json.systemPrompt;
  warnings.push(
    `${name} ran without the client's saved system prompt: an agent on this machine takes its instructions only from the suite file. To give it one, set defaults.systemPrompt in the suite file.`
  );
  return { ...plan, client: { ...plan.client, json } };
}

/** The agent's model calls for one case, on the run's lease for its model. */
export function localHarnessFor(
  plan: LocalHarnessPlan,
  args: {
    leaseScope: McpjamModelLeaseScope | undefined;
    connection: McpjamInferenceConnection | undefined;
    /** The case's canonical model: the run pre-minted its lease (`run-suite-file.ts`). */
    model: string | undefined;
  }
): SuiteFileLocalHarness | undefined {
  const { localHarness } = plan;
  const auth = args.leaseScope?.auth;
  if (!localHarness || !args.leaseScope || !auth || !args.connection || !args.model) return undefined;
  const client = args.leaseScope.getClient({
    baseUrl: resolveMcpjamBaseUrl(args.connection.baseUrl),
    getAuth: auth.getAuth,
    ...(auth.headers ? { headers: auth.headers } : {}),
    project: args.connection.projectId,
    model: args.model,
  });
  return {
    ...localHarness,
    modelFetch: (path, init) =>
      client.proxyFetch(`${MCPJAM_PROXY_PLACEHOLDER_ORIGIN}${path}`, init),
  };
}
