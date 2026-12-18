/**
 * Launch preflight for the eval features that run in MCPJam's client
 * workspace: opening an App from an entry point (`toolCall.entrypoint`),
 * checking what an App's view tool returned (`viewToolReturned`), checking
 * the context an App sent to the model (`viewContextSent`) and checking how a
 * form was answered (`serverAsked` with `answer`).
 *
 * Each needs the workspace to show the App or the form. A client with a
 * harness has no workspace (its own MCP client takes the calls, the same
 * reason `widgetRendered` is refused there), and the workspace and plugin
 * extensions roll out per caller. Either way the run is refused before any
 * iteration runs, so a refused launch costs nothing. A case using none of
 * these is unchanged and costs no rollout lookup.
 */
import { workspacePresentationHostConfig } from "@/shared/unattended-workspace";
import {
  sharedInterfaceAppsEnabled,
  sharedInterfaceEnabled,
} from "../../utils/shared-client-rollout.js";
import { harnessOfHostConfig } from "./harness-admission.js";

type AppCheckUse =
  | "global"
  | "thread"
  | "viewToolReturned"
  | "viewContextSent"
  | "serverAskedAnswer";

/** What the case does, as the refusal names it. */
const DOES: Record<AppCheckUse, string> = {
  global: "opens an App from the sidebar",
  thread: "opens an App from the conversation panel",
  viewToolReturned: "checks what an App's view tool returned",
  viewContextSent: "checks the context an App sent to the model",
  serverAskedAnswer: "checks how a form was answered",
};

/** The fields of a run's case (the recorder's `config.tests` row) this reads. */
export interface AppCheckCase {
  title?: string;
  steps?: unknown;
  /** Already includes the suite's default checks the case keeps. */
  successPredicates?: unknown;
  hostConfigOverride?: Record<string, unknown> | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function predicateUse(predicate: unknown): AppCheckUse | undefined {
  if (!isRecord(predicate)) return undefined;
  if (predicate.type === "viewContextSent") return "viewContextSent";
  if (predicate.type === "serverAsked" && predicate.answer !== undefined) {
    return "serverAskedAnswer";
  }
  return undefined;
}

/** The first thing `test` does that only the client workspace can run. */
export function appCheckUse(test: AppCheckCase): AppCheckUse | undefined {
  for (const step of Array.isArray(test.steps) ? test.steps : []) {
    if (!isRecord(step)) continue;
    if (step.kind === "toolCall" && (step.entrypoint === "global" || step.entrypoint === "thread")) {
      return step.entrypoint;
    }
    if (step.kind !== "assert" || !isRecord(step.assertion)) continue;
    if (step.assertion.kind === "viewToolReturned") return "viewToolReturned";
    const use = predicateUse(step.assertion);
    if (use) return use;
  }
  const predicates = Array.isArray(test.successPredicates) ? test.successPredicates : [];
  for (const predicate of predicates) {
    const use = predicateUse(predicate);
    if (use) return use;
  }
  return undefined;
}

/** Why the run can't launch, or `undefined` when it can. */
export async function appCheckLaunchRefusal(args: {
  hostConfig: Record<string, unknown> | null | undefined;
  cases: readonly AppCheckCase[];
  bearer: string;
}): Promise<string | undefined> {
  const uses = args.cases.flatMap((test) => {
    const use = appCheckUse(test);
    return use ? [{ test, use }] : [];
  });
  if (!uses.length) return undefined;
  // The client each case runs on, as the runner merges it.
  const onHarness = uses.find(({ test }) =>
    harnessOfHostConfig(workspacePresentationHostConfig(args.hostConfig, test.hostConfigOverride)),
  );
  if (onHarness) {
    const name = onHarness.test.title?.trim() || "A case";
    return `${name} ${DOES[onHarness.use]}, which evals can run only on clients without a harness. Choose another client for this suite, or move the case to its own suite.`;
  }
  const [workspace, apps] = await Promise.all([
    sharedInterfaceEnabled(args.bearer),
    sharedInterfaceAppsEnabled(args.bearer),
  ]);
  if (workspace && apps) return undefined;
  return uses.some(({ use }) => use === "global" || use === "thread")
    ? "Opening Apps in evals isn't turned on for this workspace yet."
    : "App checks in evals aren't turned on for this workspace yet.";
}
