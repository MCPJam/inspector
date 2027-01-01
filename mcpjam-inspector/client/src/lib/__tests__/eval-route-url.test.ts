import { describe, expect, it } from "vitest";
import {
  buildEvalsRunsPath,
  buildEvalsPath,
  buildEvaluatePath,
  legacyEvalCasePathToEvaluatePath,
} from "../app-navigation";
import type { EvalRoute } from "../eval-route-types";
import { parseEvalRouteFromUrl, type EvalRoutePrefix } from "../eval-route-url";

type Address = [
  build: (route: EvalRoute) => string,
  route: EvalRoute,
  address: string,
];

describe("eval-route-url", () => {
  // People save and share these. That each opens its own screen again is
  // checked for every route in `eval-route-url.property.test.ts`.
  it.each<Address>([
    [buildEvalsPath, { type: "list" }, "/evals"],
    [buildEvalsPath, { type: "create" }, "/evals/create"],
    [
      buildEvalsPath,
      { type: "suite-overview", suiteId: "s1", view: "executions" },
      "/evals/suite/s1?view=executions",
    ],
    [
      buildEvalsPath,
      { type: "suite-overview", suiteId: "s1", fromCommit: "manual-xyz" },
      "/evals/suite/s1?fromCommit=manual-xyz",
    ],
    // `reviewUrl` in an import reply is this link.
    [
      buildEvalsPath,
      { type: "suite-overview", suiteId: "s1", importJob: "job_77" },
      "/evals/suite/s1?importJob=job_77",
    ],
    [
      buildEvalsPath,
      {
        type: "run-detail",
        suiteId: "s1",
        runId: "r1",
        iteration: "i3",
        insightsFocus: true,
        compareToRunId: "base",
      },
      "/evals/suite/s1/runs/r1?iteration=i3&insights=1&compareTo=base",
    ],
    // A case always opens in Evaluate.
    [
      buildEvalsPath,
      {
        type: "test-edit",
        suiteId: "s1",
        testId: "t1",
        openCompare: true,
        iteration: "i42",
      },
      "/evaluate/suite/s1/test/t1/edit?compare=1&iteration=i42",
    ],
    [
      buildEvalsPath,
      { type: "test-edit", suiteId: "s1", testId: "t1", checks: true },
      "/evaluate/suite/s1/test/t1/edit?checks=1",
    ],
    [
      buildEvaluatePath,
      {
        type: "test-edit",
        suiteId: "preview:asana:create-and-assign",
        testId: "case-create-task",
        fromEvalServer: "srv-a",
      },
      "/evaluate/suite/preview%3Aasana%3Acreate-and-assign/test/case-create-task/edit?fromEvalServer=srv-a",
    ],
    [
      buildEvalsRunsPath,
      {
        type: "commit-detail",
        commitSha: "abc1",
        suite: "s1",
        iteration: "i4",
      },
      "/evals/runs/commit/abc1?suite=s1&iteration=i4",
    ],
    [
      buildEvalsRunsPath,
      {
        type: "suite-overview",
        suiteId: "s1",
        view: "test-cases",
        fromCommit: "sha9",
      },
      "/evals/runs/suite/s1?view=test-cases&fromCommit=sha9",
    ],
    [buildEvaluatePath, { type: "list" }, "/evaluate"],
    [buildEvaluatePath, { type: "create" }, "/evaluate/create"],
    [
      buildEvaluatePath,
      { type: "eval-server", serverId: "srv-a" },
      "/evaluate/eval-server/srv-a",
    ],
    [
      buildEvaluatePath,
      { type: "suite-overview", suiteId: "s1" },
      "/evaluate/suite/s1",
    ],
    [
      buildEvaluatePath,
      {
        type: "run-detail",
        suiteId: "s1",
        runId: "r1",
        testCaseId: "c1",
        view: "review",
      },
      "/evaluate/suite/s1/runs/r1?case=c1&view=review",
    ],
    [
      buildEvaluatePath,
      {
        type: "suite-edit",
        suiteId: "s1",
        tab: "evaluators",
        fromCaseChecks: "c1",
      },
      "/evaluate/suite/s1/settings/evaluators?fromCaseChecks=c1",
    ],
    // EBB-14: this address was right and still 404'd, because the router did
    // not have it. `route-elements-coverage.test.ts` guards that half.
    [
      buildEvaluatePath,
      { type: "run-detail", suiteId: "s1", runId: "r1", comparison: true },
      "/evaluate/suite/s1/runs/r1/compare",
    ],
    [
      buildEvaluatePath,
      {
        type: "run-detail",
        suiteId: "s1",
        runId: "r1",
        resultPage: { caseKey: "c1", target: "r2~claude-sonnet:high/x" },
      },
      "/evaluate/suite/s1/runs/r1/cases/c1?target=r2%7Eclaude-sonnet%3Ahigh%2Fx",
    ],
    [
      buildEvaluatePath,
      {
        type: "run-detail",
        suiteId: "s1",
        runId: "r1",
        resultPage: {
          caseKey: "title:Refund / partial?",
          iterationId: "i1",
          tab: "trace",
        },
      },
      "/evaluate/suite/s1/runs/r1/cases/title%3ARefund%20%2F%20partial%3F/iterations/i1?tab=trace",
    ],
    // A screen this mode does not have goes to its list.
    [buildEvalsPath, { type: "commit-detail", commitSha: "abc1" }, "/evals"],
    [buildEvalsPath, { type: "eval-server", serverId: "srv-a" }, "/evals"],
    [
      buildEvaluatePath,
      { type: "commit-detail", commitSha: "abc1" },
      "/evaluate",
    ],
  ])("%o of %o is %s", (build, route, address) => {
    expect(build(route)).toBe(address);
  });

  // Addresses the app no longer makes, or never made, that people still have.
  it.each<[EvalRoutePrefix, string, EvalRoute]>([
    ["/evals", "/evals/suite/s1/edit", { type: "suite-edit", suiteId: "s1" }],
    [
      "/evaluate",
      "/evaluate/suite/s1/edit?fromCaseChecks=c1",
      {
        type: "suite-edit",
        suiteId: "s1",
        tab: "evaluators",
        fromCaseChecks: "c1",
      },
    ],
    [
      "/evals",
      "/evals/suite/s1/test/t1/edit?compare=true",
      { type: "test-edit", suiteId: "s1", testId: "t1", openCompare: true },
    ],
    [
      "/evals",
      "/evals/suite/s1/test/t1/edit?compare=yes",
      { type: "test-edit", suiteId: "s1", testId: "t1", openCompare: true },
    ],
    [
      "/evaluate",
      "/evaluate/suite/s1/runs/r1/cases/c1/iterations/i1?tab=bogus",
      {
        type: "run-detail",
        suiteId: "s1",
        runId: "r1",
        resultPage: { caseKey: "c1", iterationId: "i1" },
      },
    ],
    ["/evals", "/evals/eval-server/srv-a", { type: "list" }],
    ["/evals/runs", "evals/runs", { type: "list" }],
  ])("%s still opens %s", (prefix, address, route) => {
    const [path, search] = address.split("?");
    expect(parseEvalRouteFromUrl(prefix, path, search)).toEqual(route);
  });

  it.each(["/evaluate", "/evals", "/evals/runs"])(
    "preserves prepared case context from a saved %s editor URL",
    (prefix) => {
      const path = legacyEvalCasePathToEvaluatePath(
        `${prefix}/suite/preview%20suite/test/preview%20case/edit`,
        "?fromEvalServer=server%2B1",
      );
      const [pathname, search] = path.split("?");
      expect(
        parseEvalRouteFromUrl(
          "/evaluate",
          `/p/j5766hzmwwsapwvkr94c1zegkh7q5kee${pathname}`,
          search,
        ),
      ).toEqual({
        type: "test-edit",
        suiteId: "preview suite",
        testId: "preview case",
        fromEvalServer: "server+1",
      });
    },
  );
});
