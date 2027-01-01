import { isDeepStrictEqual } from "node:util";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import {
  evaluateToolCalls,
  findToolCallRetries,
  markFailedToolCalls,
  pairToolCalls,
  type EvalMatchOptions,
  type EvalToolCall,
} from "../src/matchers";

type Args = Record<string, unknown>;
type ArgumentMode = NonNullable<EvalMatchOptions["argumentMatching"]>;

const TOOLS = ["read", "write"];
const ORDERS = ["ignore", "strict", "superset"] as const;
const MODES = ["partial", "exact", "ignore"] as const;
const PLACEHOLDERS =
  "any string number boolean object array null Number STRING".split(" ");
const VALUES: unknown[] = [
  ...[1, 2, "1", "cat", "number", true, null, [1, 2], [2, 1], {}, { a: 1 }],
  ...[[1, { a: 1 }], [1, { a: 2 }], { a: 1, b: [2] }, { b: [2], a: 1 }],
];

/** What a person means by a placeholder, one line per word. */
function isKind(placeholder: string, value: unknown): boolean {
  const word = placeholder.toLowerCase();
  if (word === "any") return value !== undefined;
  if (word === "null") return value === null;
  if (word === "array") return Array.isArray(value);
  if (word === "object")
    return Object.prototype.toString.call(value) === "[object Object]";
  return typeof value === word;
}

/** Whether these arguments are what the author asked for. */
function wanted(expected: Args, actual: Args, mode: ArgumentMode): boolean {
  if (mode === "ignore") return true;
  if (mode === "exact") return isDeepStrictEqual(expected, actual);
  return Object.entries(expected).every(([key, value]) =>
    typeof value === "string" && PLACEHOLDERS.includes(value)
      ? isKind(value, actual[key])
      : isDeepStrictEqual(value, actual[key]),
  );
}

function fits(
  expected: EvalToolCall,
  actual: EvalToolCall,
  mode: ArgumentMode,
): boolean {
  if (expected.toolName !== actual.toolName) return false;
  // Arguments that were not read whole satisfy only a call that asks for none.
  const args = expected.arguments;
  if (actual.inexactArguments)
    return (
      mode === "ignore" ||
      (mode === "partial" && Object.keys(args).length === 0)
    );
  return wanted(args, actual.arguments, mode);
}

/** Tries every way to give each expected call its own actual call. */
function canAssign(
  expected: EvalToolCall[],
  actual: EvalToolCall[],
  order: (typeof ORDERS)[number],
  modeOf: (index: number) => ArgumentMode,
  at = 0,
  used: readonly number[] = [],
): boolean {
  if (at === expected.length) return true;
  return actual.some(
    (call, index) =>
      !used.includes(index) &&
      (order !== "strict" || index === at) &&
      (order !== "superset" || used.every((earlier) => earlier < index)) &&
      fits(expected[at]!, call, modeOf(at)) &&
      canAssign(expected, actual, order, modeOf, at + 1, [...used, index]),
  );
}

const show = (value: unknown) => JSON.stringify(value);

function drawArgs(draw: Draw, values: unknown[]): Args {
  const args: Args = {};
  for (const key of ["x", "y"]) {
    if (draw.choice(2) > 0) args[key] = draw.pick(values);
  }
  // Same arguments, written in another order.
  return draw.choice(3) === 3
    ? Object.fromEntries(Object.entries(args).reverse())
    : args;
}

function drawCalls(draw: Draw) {
  // A small set of argument objects, so equal calls are common.
  const pool = [{}, drawArgs(draw, VALUES), drawArgs(draw, VALUES)];
  const actual = draw.list(5, (): EvalToolCall => {
    const flags = draw.choice(6);
    return {
      toolName: draw.pick(TOOLS),
      arguments: draw.pick(pool),
      ...([1, 2, 4].includes(flags) ? { failed: true } : {}),
      ...([3, 4].includes(flags) ? { inexactArguments: true } : {}),
    };
  });
  // Half the time the agent did what was asked, perhaps in another order.
  const asked = draw.choice(1) === 1;
  const expected = asked
    ? actual
        .filter(() => draw.choice(2) > 0)
        .map(({ toolName, arguments: args }) => ({
          toolName,
          // Now and then ask for something close to what the agent sent.
          arguments:
            draw.choice(5) === 5 ? { ...args, x: draw.pick(VALUES) } : args,
        }))
    : draw.list(3, (): EvalToolCall => ({
        toolName: draw.pick(TOOLS),
        arguments: draw.choice(1)
          ? drawArgs(draw, [...VALUES, ...PLACEHOLDERS])
          : draw.pick(pool),
      }));
  if (asked && draw.choice(1) === 1) expected.reverse();
  draw.note(`expected ${show(expected)}`);
  draw.note(`actual ${show(actual)}`);
  return { expected, actual };
}

const identical = (a: EvalToolCall, b: EvalToolCall) =>
  !a.inexactArguments &&
  !b.inexactArguments &&
  a.toolName === b.toolName &&
  isDeepStrictEqual(a.arguments, b.arguments);

describe("evaluateToolCalls", () => {
  it("passes exactly when every expected call has its own actual call and the extras fit the cap", async () => {
    const report = await checkProperty(
      (draw) => {
        const { expected, actual } = drawCalls(draw);
        const order = draw.pick(ORDERS);
        const mode = draw.pick(MODES);
        const cap = draw.pick([null, 0, 1, 2]);
        const perCall = draw.choice(1)
          ? expected.map(() => draw.pick(MODES))
          : undefined;
        const modeOf = (index: number) => perCall?.[index] ?? mode;
        draw.note(show({ order, mode, cap, perCall }));

        const result = evaluateToolCalls(
          expected,
          actual,
          {
            toolCallOrder: order,
            argumentMatching: mode,
            maxExtraToolCalls: cap,
          },
          perCall,
        );
        const retried = actual.filter(
          (call, index) =>
            call.failed &&
            actual.slice(index + 1).some((later) => identical(call, later)),
        );
        const graded = actual.filter((call) => !retried.includes(call));
        const possible =
          actual.length > 0 &&
          canAssign(expected, graded, order, modeOf) &&
          (cap === null || graded.length - expected.length <= cap);

        if (result.passed && !possible) return "a pass needs an assignment";
        if (!result.passed && possible) {
          // Known gap: see "a loose expectation beside a stricter one" below.
          const loose = expected.some((_, index) => modeOf(index) !== "exact");
          const uniform = !perCall && mode === "ignore";
          if (order !== "ignore" || !loose || uniform)
            return "an assignment means a pass";
          draw.saw("a loose expectation took a stricter one's call");
          return;
        }
        if (!result.passed || expected.length > 0)
          draw.saw(`${result.passed ? "passed" : "failed"} ${order} ${mode}`);
        if (result.passed && expected.length > 1)
          draw.saw(`passed two or more ${order}`);
        if (retried.length > 0) draw.saw("retried");
        if (perCall && result.passed) draw.saw("passed with a mode per call");

        // Every call lands in one place, and nothing is made up.
        const { missing, extra, argumentMismatches, retries } = result;
        if (
          !isDeepStrictEqual(
            missing,
            expected.filter((c) => missing.includes(c)),
          )
        )
          return "missing calls are expected calls, in order";
        if (
          !isDeepStrictEqual(
            extra,
            graded.filter((c) => extra.includes(c)),
          )
        )
          return "extra calls are calls the agent made, in order";
        if (
          actual.length > 0 &&
          expected.length - missing.length !== graded.length - extra.length
        )
          return "each found call uses up one actual call";
        if (retries.length !== (actual.length ? retried.length : 0))
          return "retries are listed";
        for (const {
          toolName,
          expectedArgs,
          actualArgs,
        } of argumentMismatches) {
          draw.saw("wrong arguments");
          if (
            !graded.some(
              (c) => c.toolName === toolName && c.arguments === actualArgs,
            )
          )
            return "wrong arguments come from a call of that tool";
          if (
            !expected.some(
              (c, index) =>
                c.arguments === expectedArgs &&
                !wanted(expectedArgs, actualArgs, modeOf(index)),
            )
          )
            return "right arguments are never reported as wrong";
        }
        if (perCall) {
          const compares = (_: unknown, index: number) =>
            modeOf(index) !== "ignore";
          const compared = expected.filter(
            (c, index) => compares(c, index) && !missing.includes(c),
          );
          if (
            !isDeepStrictEqual(result.argumentComparisons, {
              expected: expected.filter(compares).length,
              compared: compared.length,
            })
          )
            return "argument comparisons are counted";
        }
      },
      { runs: 20_000, seed: 1 },
    );
    for (const order of ORDERS)
      expect(report.saw[`passed two or more ${order}`]).toBeGreaterThan(200);
    for (const order of ORDERS)
      for (const mode of MODES) {
        expect(report.saw[`passed ${order} ${mode}`]).toBeGreaterThan(200);
        expect(report.saw[`failed ${order} ${mode}`]).toBeGreaterThan(200);
      }
    expect(report.saw["retried"]).toBeGreaterThan(1_000);
    expect(report.saw["wrong arguments"]).toBeGreaterThan(1_000);
    expect(report.saw["passed with a mode per call"]).toBeGreaterThan(500);
    expect(
      report.saw["a loose expectation took a stricter one's call"],
    ).toBeLessThan(50);
  });

  it.each([null, [1], "text", undefined])(
    "never finds an expected value in arguments that are %j",
    (args) => {
      const expected = [{ toolName: "read", arguments: { 0: 1 } }];
      const actual = [{ toolName: "read", arguments: args }];
      expect(
        pairToolCalls(expected, actual, "ignore", "partial")
          .argumentMismatchExpected,
      ).toEqual([0]);
    },
  );

  it("reads left out arguments as none, and names the mode of a mismatch", () => {
    const none = [{ toolName: "read", arguments: {} }];
    const leftOut = [{ toolName: "read", arguments: undefined }];
    expect(
      pairToolCalls(none, leftOut, "ignore", "exact").argumentMismatchExpected,
    ).toEqual([]);
    const some = [{ toolName: "read", arguments: { x: 1 } }];
    const { argumentMismatches } = evaluateToolCalls(some, none, {}, ["exact"]);
    expect(argumentMismatches).toEqual([
      expect.objectContaining({ argumentMatching: "exact" }),
    ]);
  });

  describe("in any order, a loose expectation beside a stricter one", () => {
    const loose = { toolName: "read", arguments: {} };
    const strict = { toolName: "read", arguments: { x: 1 } };
    const actual = [strict, { toolName: "read", arguments: { x: 2 } }];

    it("passes when the stricter one is listed first", () => {
      expect(evaluateToolCalls([strict, loose], actual).passed).toBe(true);
    });

    // PP-447: each expectation takes the first call that fits, so the loose
    // one takes the only call the stricter one accepts.
    it.fails("passes when the loose one is listed first", () => {
      expect(evaluateToolCalls([loose, strict], actual).passed).toBe(true);
    });
  });

  it("says a call is missing only when no unclaimed call of that tool could stand in for it", async () => {
    const report = await checkProperty(
      (draw) => {
        const { expected, actual } = drawCalls(draw);
        const order = draw.pick(ORDERS);
        const mode = draw.pick(MODES);
        draw.note(show({ order, mode }));
        const pairs = pairToolCalls(expected, actual, order, mode);
        const {
          expectedToActual,
          argumentMismatchExpected,
          unverifiedArgumentPairs,
        } = pairs;
        const claimed = [
          ...expectedToActual.values(),
          ...unverifiedArgumentPairs.values(),
        ];
        if (new Set(claimed).size !== claimed.length)
          return "a call is claimed once";

        for (const [index, call] of expected.entries()) {
          const partner = expectedToActual.get(index);
          const wrong = argumentMismatchExpected.includes(index);
          if (partner !== undefined) {
            if (order === "strict" && partner !== index)
              return "strict pairs by position";
            if (fits(call, actual[partner]!, mode) === wrong)
              return "a pair fits, or is reported as wrong";
            continue;
          }
          draw.saw("missing");
          const reachable = actual.flatMap((other, at) => {
            if (claimed.includes(at) || other.toolName !== call.toolName)
              return [];
            if (order === "strict" && at !== index) return [];
            // Under superset an earlier expected call already walked past these.
            const passed =
              order === "superset" &&
              expected.some(
                (_, e) =>
                  e < index &&
                  (expectedToActual.get(e) === undefined ||
                    argumentMismatchExpected.includes(e) ||
                    expectedToActual.get(e)! > at),
              );
            return passed ? [] : [at];
          });
          const unread = unverifiedArgumentPairs.get(index);
          if (unread === undefined) {
            if (reachable.length > 0) return "a missing call has no stand-in";
            continue;
          }
          if (reachable.some((at) => !actual[at]!.inexactArguments))
            return "a call read whole is a better stand-in";
          draw.saw("not read whole");
          if (
            !actual[unread]!.inexactArguments ||
            actual[unread]!.toolName !== call.toolName
          )
            return "unverified evidence is a call of that tool that was not read whole";
        }
      },
      { runs: 10_000, seed: 2 },
    );
    expect(report.saw["missing"]).toBeGreaterThan(1_000);
    expect(report.saw["not read whole"]).toBeGreaterThan(300);
  });

  it("fails without calls, and a negative test passes only without calls", async () => {
    await checkProperty(
      (draw) => {
        const { expected, actual } = drawCalls(draw);
        const negative = evaluateToolCalls(expected, actual, {
          isNegativeTest: true,
        });
        if (negative.passed !== (actual.length === 0))
          return "negative means no calls";
        if (negative.extra !== actual || negative.retries.length > 0)
          return "every call counts against a negative test";
        const silent = evaluateToolCalls(expected, []);
        if (silent.passed || silent.missing !== expected)
          return "silence is never a pass";
      },
      { runs: 500, seed: 3 },
    );
    // Stored rows can lack either list.
    const none = JSON.parse("null");
    expect(evaluateToolCalls(none, [])).toMatchObject({ missing: [] });
    expect(evaluateToolCalls([], none)).toMatchObject({ passed: false });
  });

  it("points each retried failure at the next identical call", async () => {
    const report = await checkProperty(
      (draw) => {
        const { actual } = drawCalls(draw);
        const right = actual.flatMap((call, actualIndex) => {
          const retriedByIndex = actual.findIndex(
            (later, at) => at > actualIndex && identical(call, later),
          );
          if (!call.failed || retriedByIndex < 0) return [];
          const { toolName, arguments: args } = call;
          return [{ toolName, arguments: args, actualIndex, retriedByIndex }];
        });
        if (right.length > 1) draw.saw("chain");
        if (!isDeepStrictEqual(findToolCallRetries(actual), right))
          return "retries point at the next identical call";
      },
      { runs: 10_000, seed: 4 },
    );
    expect(report.saw["chain"]).toBeGreaterThan(50);
  });

  it("marks a call failed exactly when an error names its id", async () => {
    const report = await checkProperty(
      (draw) => {
        const ids = [undefined, "", "a", "b"];
        const calls = draw.list(4, () => {
          const toolCallId = draw.pick(ids);
          return {
            toolName: "read",
            arguments: {},
            ...(toolCallId === undefined ? {} : { toolCallId }),
          };
        });
        const errors = draw.list(3, () => ({ toolCallId: draw.pick(ids) }));
        draw.note(show({ calls, errors }));
        const before = structuredClone(calls);
        const marked = markFailedToolCalls(calls, errors);
        if (!isDeepStrictEqual(calls, before)) return "the input is untouched";
        if (marked === calls || marked.length !== calls.length)
          return "every call comes back in a new list";
        for (const [index, call] of calls.entries()) {
          const named =
            !!call.toolCallId &&
            errors.some((error) => error.toolCallId === call.toolCallId);
          if (named) draw.saw("named");
          if (named) {
            if (!isDeepStrictEqual(marked[index], { ...call, failed: true }))
              return "a named call is marked";
          } else if (marked[index] !== call)
            return "other calls are left alone";
        }
      },
      { runs: 2_000, seed: 5 },
    );
    expect(report.saw["named"]).toBeGreaterThan(300);
  });
});
