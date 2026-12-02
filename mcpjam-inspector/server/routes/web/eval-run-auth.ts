import { makeFunctionReference } from "convex/server";
import type { Context } from "hono";
import { createConvexClient } from "../../services/evals/route-helpers.js";
import { prepareEvalRunBearer } from "../../services/evals/request-run-bearer.js";
import { hostedRunBearer } from "../../services/evals/hosted-run-bearer.js";
import {
  createSwitchableRunBearer,
  type SwitchableRunBearer,
  type RunBearer,
  stopRunBearer,
} from "../../utils/run-bearer.js";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { ErrorCode, WebRouteError } from "./errors.js";

const getTestSuiteForProject = makeFunctionReference<
  "query",
  { suiteId: string },
  { projectId?: string } | null
>("testSuites:getTestSuite");

export function switchableWebRunAuth(originalBearer: string) {
  return {
    convexClient: createConvexClient(originalBearer),
    managerBearer: createSwitchableRunBearer(originalBearer),
  };
}

export async function createWebEvalLaunchAuth(
  c: Context,
  rawBody: Record<string, unknown>,
  parsedBody: { suiteId?: string; projectId?: string },
) {
  const originalBearer = await getConvexBearerForRequest(c);
  const auth = switchableWebRunAuth(originalBearer);
  if (parsedBody.suiteId) {
    const suite = await auth.convexClient.query(getTestSuiteForProject, {
      suiteId: parsedBody.suiteId,
    });
    const suiteProjectId = suite?.projectId;
    if (typeof suiteProjectId !== "string" || !suiteProjectId) {
      throw new WebRouteError(404, ErrorCode.NOT_FOUND, "Saved suite not found.");
    }
    if (parsedBody.projectId && parsedBody.projectId !== suiteProjectId) {
      throw new WebRouteError(400, ErrorCode.VALIDATION_ERROR, "projectId does not match the saved suite.");
    }
    parsedBody.projectId = suiteProjectId;
    rawBody.projectId = suiteProjectId;
  }
  return auth;
}

export async function prepareWebEvalRunBearer(
  c: Context,
  projectId: string,
  originalBearer: string,
  managerBearer: SwitchableRunBearer,
  existingRunBearer?: RunBearer,
): Promise<SwitchableRunBearer> {
  const includeDetachedRunOrigin =
    c.get("authMethod") === "authkit_jwt" && !c.get("guestId");
  if (includeDetachedRunOrigin) {
    managerBearer.switchTo(await prepareEvalRunBearer(c, projectId, originalBearer, {
      includeDetachedRunOrigin,
      retryWhenSessionListUnavailable: true,
    }));
  } else if (existingRunBearer) {
    managerBearer.switchTo(existingRunBearer);
  }
  return managerBearer;
}

export interface WebEvalRunLifecycle {
  convexAuthToken: RunBearer;
  createRunBearer: (projectId: string) => Promise<SwitchableRunBearer>;
  close: () => Promise<void>;
  stop: () => void;
}

export async function createWebEvalRunLifecycle(
  c: Context,
  projectId: string,
  requestBearer: string,
  managerBearer: SwitchableRunBearer,
  cleanup: () => Promise<void>,
): Promise<WebEvalRunLifecycle> {
  const includeDetachedRunOrigin =
    c.get("authMethod") === "authkit_jwt" && !c.get("guestId");
  const runBearer = includeDetachedRunOrigin
    ? undefined
    : await hostedRunBearer(c, projectId, requestBearer);
  let runBearerAttached = false;
  return {
    convexAuthToken: runBearer ?? requestBearer,
    createRunBearer: async (nextProjectId) => {
      const runAuth = await prepareWebEvalRunBearer(
        c,
        nextProjectId,
        requestBearer,
        managerBearer,
        runBearer,
      );
      runBearerAttached = true;
      return runAuth;
    },
    close: async () => {
      try {
        await cleanup();
      } finally {
        if (!runBearerAttached) runBearer?.stop();
      }
    },
    stop: () => stopRunBearer(managerBearer),
  };
}

export async function prepareWebEvalRunWithLifecycle<T>(
  lifecycle: WebEvalRunLifecycle,
  prepare: (
    auth: Pick<WebEvalRunLifecycle, "convexAuthToken" | "createRunBearer">,
  ) => Promise<T>,
): Promise<T> {
  try {
    return await prepare(lifecycle);
  } catch (error) {
    try {
      await lifecycle.close();
    } finally {
      lifecycle.stop();
    }
    throw error;
  }
}
