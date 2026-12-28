import { expect, test } from "vitest";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import {
  buildEvalsPath,
  buildEvalsRunsPath,
  buildEvaluatePath,
} from "../app-navigation";
import { ITERATION_TABS, type EvalRoute } from "../eval-route-types";
import {
  evalsModeForPathname,
  parseEvalRouteFromUrl,
  type EvalRoutePrefix,
} from "../eval-route-url";

const PROJECT = "/p/j5766hzmwwsapwvkr94c1zegkh7q5kee";
const PREFIXES: EvalRoutePrefix[] = ["/evaluate", "/evals", "/evals/runs"];
const BUILD = {
  "/evaluate": buildEvaluatePath,
  "/evals": buildEvalsPath,
  "/evals/runs": buildEvalsRunsPath,
};

// Case keys hold a title a person typed; the rest are ids.
const IDS = [
  "s1",
  "title:Refund / partial?",
  "100% off & more",
  "a+b#c",
  "é 😀",
  "edit",
];
const parse = (prefix: EvalRoutePrefix, address: string) => {
  const { pathname, search } = new URL(address, "https://app.test");
  return parseEvalRouteFromUrl(prefix, pathname, search);
};
/** Absent and undefined mean the same thing in a route. */
const text = (route: EvalRoute | null) =>
  JSON.stringify(
    route &&
      Object.fromEntries(
        Object.entries(route).sort(([a], [b]) => (a < b ? -1 : 1)),
      ),
  );

/** Any screen the app can link to, as its link should read back. */
function drawRoute(draw: Draw): EvalRoute {
  const id = () => draw.pick(IDS);
  const maybe = () => draw.pick([undefined, ...IDS]);
  const on = () => draw.pick([undefined, true] as const);
  const suiteId = id();
  switch (draw.choice(9)) {
    case 0:
      return { type: "list" };
    case 1:
      return { type: "create" };
    case 2:
      return { type: "eval-server", serverId: id() };
    case 3:
      return {
        type: "suite-overview",
        suiteId,
        view: draw.pick(["runs", "test-cases", "executions", "cross-host"]),
        fromCommit: maybe(),
        importJob: maybe(),
      };
    case 4:
      return {
        type: "run-detail",
        suiteId,
        runId: id(),
        iteration: maybe(),
        testCaseId: maybe(),
        insightsFocus: on(),
        compareToRunId: maybe(),
        comparison: on(),
        view: draw.pick([undefined, "review"]),
      };
    case 5:
      return {
        type: "run-detail",
        suiteId,
        runId: id(),
        resultPage: {
          caseKey: id(),
          target: maybe(),
          iterationId: maybe(),
          tab: draw.pick([undefined, ...ITERATION_TABS]),
        },
      };
    case 6:
      return { type: "test-detail", suiteId, testId: id(), iteration: maybe() };
    case 7:
      return {
        type: "test-edit",
        suiteId,
        testId: id(),
        openCompare: on(),
        checks: on(),
        iteration: maybe(),
        fromEvalServer: maybe(),
      };
    case 8:
      return {
        type: "suite-edit",
        suiteId,
        fromCaseChecks: maybe(),
        tab: draw.pick([undefined, "evaluators"]),
      };
    default:
      return {
        type: "commit-detail",
        commitSha: id(),
        suite: maybe(),
        iteration: maybe(),
      };
  }
}

test("a link opens the screen it was made for", async () => {
  const report = await checkProperty(
    (draw) => {
      const route = drawRoute(draw);
      const from = draw.pick(PREFIXES);
      const link = BUILD[from](route);
      draw.note(`${from}: ${text(route)} -> ${link}`);

      const isCase = route.type === "test-edit" || route.type === "test-detail";
      const prefix = isCase ? "/evaluate" : from;
      const project = draw.pick(["", PROJECT]);
      const got = parse(prefix, `${project}${link}`);
      const hasNoScreen =
        (route.type === "eval-server" && prefix !== "/evaluate") ||
        (route.type === "commit-detail" && prefix !== "/evals/runs");
      const isResult = route.type === "run-detail" && route.resultPage;
      if (hasNoScreen || (isResult && prefix !== "/evaluate")) {
        draw.saw("sent to the list");
        return got?.type === "list" ? undefined : "a screen with no home here";
      }
      if (text(got) !== text(route)) return "opened another screen";
    },
    { runs: 4000, seed: 91, maxMs: 150 },
  );
  expect(report.saw["sent to the list"]).toBeGreaterThan(200);
});

// Real addresses to start from, so most cases reach a screen.
const STEMS = [
  "",
  "suite/s1",
  "suite/s1/settings",
  "suite/s1/runs/r1",
  "suite/s1/runs/r1/cases/c1",
  "suite/s1/test/c1",
];
const WORDS = [
  ...[
    "suite",
    "s1",
    "runs",
    "test",
    "edit",
    "settings",
    "evaluators",
    "compare",
  ],
  ...["cases", "iterations", "commit", "create", "eval-server", "%zz", ""],
];
const QUERIES = [
  ...[
    "view=runs",
    "view=review",
    "view=nope",
    "tab=trace",
    "tab=nope",
    "insights=yes",
  ],
  ...[
    "compare=true",
    "compare=0",
    "checks=1",
    "case=",
    "fromCaseChecks=c1",
    "target=t",
  ],
];

test("any address belongs to one mode, and its own link opens the same screen", async () => {
  const report = await checkProperty(
    (draw) => {
      const words = Array.from({ length: draw.choice(3) }, () =>
        draw.pick(WORDS),
      );
      const start = draw.pick([
        ...PREFIXES,
        "/evals/runsx",
        "/evalsx",
        "/chat",
      ]);
      const stem = draw.pick(STEMS);
      const path = [start, ...(stem ? [stem] : []), ...words].join("/");
      const query = draw.list(3, () => draw.pick(QUERIES)).join("&");
      const project = draw.pick(["", PROJECT]);
      const address = `${project}${path}?${query}`;
      draw.note(address);

      const owners = PREFIXES.filter(
        (prefix) => parse(prefix, address) !== null,
      );
      const known = PREFIXES.some(
        (prefix) => path === prefix || path.startsWith(`${prefix}/`),
      );
      if (owners.length !== (known ? 1 : 0))
        return "wrong number of modes claim it";
      const [owner] = owners;
      if (!owner) return;
      if (
        (evalsModeForPathname(`${project}${path}`) === "runs") !==
        (owner === "/evals/runs")
      ) {
        return "the header shows the other mode";
      }
      const route = parse(owner, address);
      if (!route) return "no screen";
      if (route.type !== "list") draw.saw(route.type);
      const link = BUILD[owner](route);
      const home = link.startsWith("/evaluate") ? "/evaluate" : owner;
      if (text(parse(home, link)) !== text(route))
        return "its own link opens another screen";
    },
    { runs: 8000, seed: 92, maxMs: 150 },
  );
  expect(report.saw["run-detail"]).toBeGreaterThan(200);
  expect(report.saw["suite-edit"]).toBeGreaterThan(100);
});

const SCREENS = STEMS.map((stem) => `/evaluate/${stem}`);
const typesOf = (addresses: string[]) =>
  addresses.map((address) => parse("/evaluate", address)?.type);

test("each address opens its own screen", () => {
  expect(typesOf(SCREENS)).toEqual([
    "list",
    "suite-overview",
    "suite-edit",
    "run-detail",
    "run-detail",
    "test-detail",
  ]);
});

// Known failure (PP-447): the router accepts the slash, then the list opens.
test.fails("a slash at the end changes nothing", () => {
  expect(typesOf(SCREENS.map((screen) => `${screen}/`))).toEqual(
    typesOf(SCREENS),
  );
});
