import { isDeepStrictEqual } from "node:util";
import { expect, test } from "vitest";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import {
  extractRefusedToolCalls,
  extractToolCallsExcludingPolicyBlocks,
  extractToolCallsFromConversation,
  mergeToolCalls,
  type ProjectedToolCall,
} from "../eval-tool-call-projection";

/** One thing the model did, and what became of it. */
type Call = {
  id: string;
  name: string;
  input: Record<string, unknown>;
  fate:
    | "ran"
    | "failed"
    | "refused"
    | "blocked"
    | "vendor"
    | "turned-down"
    | "inexact";
};

function drawCalls(draw: Draw): Call[] {
  return Array.from({ length: draw.choice(5) }, (_, at) => ({
    id: String(at),
    name: draw.pick(["search", "x"]),
    input: draw.pick([{}, { q: "x" }]),
    fate: draw.pick([
      "ran",
      "ran",
      "failed",
      "refused",
      "blocked",
      "vendor",
      "turned-down",
      "inexact",
    ]),
  }));
}

/** Calls that never ran on a server. */
const UNGRADED = ["refused", "vendor", "turned-down"];
/** Calls the reader is shown as refused. */
const REFUSED = ["refused", "turned-down"];

const MARKS: Partial<Record<Call["fate"], object[]>> = {
  refused: [{ rejectedToolCall: true }],
  vendor: [
    { webClientMatch: "client-tool" },
    { webClientMatch: "narration-only" },
    { webReceipt: false },
  ],
  "turned-down": [{ webReceipt: false }],
  inexact: [{ inexactArguments: true }],
};

/** A call as one of the recorders writes it. */
function record(draw: Draw, call: Call, spellings: string[]) {
  const marks = MARKS[call.fate];
  return {
    toolCallId: call.id,
    [draw.pick(["toolName", "name"])]: call.name,
    [draw.pick(spellings)]: call.input,
    ...(marks
      ? {
          providerOptions: {
            mcpjam: {
              ...draw.pick(marks),
              ...(call.fate === "turned-down"
                ? { webRefusal: `no ${call.id}` }
                : {}),
            },
          },
        }
      : {}),
  };
}

/** The same calls in the shapes a run and its saved transcript use. */
function drawConversation(draw: Draw, calls: Call[]) {
  // The steps see what their run dispatched, never a client's marked calls.
  const stepped = calls.filter(
    ({ fate }) =>
      !["vendor", "turned-down", "inexact"].includes(fate) &&
      draw.choice(1) === 1,
  );
  const steps = stepped.map((call) => ({
    toolCalls: [record(draw, call, ["args", "input"])],
  }));
  const messages: object[] = calls.flatMap((call): object[] => {
    const inline =
      !REFUSED.includes(call.fate) &&
      call.fate !== "inexact" &&
      draw.choice(4) === 4;
    const said = inline
      ? {
          role: "assistant",
          ...draw.pick([
            {},
            { content: "" },
            { content: [{ type: "text", text: "Looking" }] },
          ]),
          toolCalls: [record(draw, call, ["args", "input"])],
        }
      : {
          role: "assistant",
          content: [
            { type: "text", text: "Looking" },
            {
              type: "tool-call",
              // The refusing engine never writes `parameters`.
              ...record(
                draw,
                call,
                REFUSED.includes(call.fate)
                  ? ["input", "args"]
                  : ["input", "parameters", "args"],
              ),
            },
          ],
        };
    const bad = call.fate === "failed" || call.fate === "refused";
    const output = bad
      ? { type: "error-text", value: `no ${call.id}` }
      : call.fate === "turned-down"
        ? { type: "error-text", value: "the page's own words" }
        : { type: "text", value: "ok" };
    const part = {
      type: "tool-result",
      toolCallId: call.id,
      toolName: call.name,
      output,
      // A web client's result repeats its call's marks.
      ...(call.fate === "turned-down"
        ? { providerOptions: { mcpjam: { webRefusal: `no ${call.id}` } } }
        : {}),
    };
    return [said, { role: "tool", content: [part] }];
  });
  // An old transcript's call has no id, so no mark can name it.
  const old = draw.choice(3) === 3;
  if (old) {
    messages.push({
      role: "assistant",
      content: [{ type: "tool-call", toolName: "old", input: {} }],
    });
  }
  // Only the assistant makes calls.
  messages.unshift({
    role: "user",
    content: [
      {
        type: "tool-call",
        toolCallId: "0",
        toolName: "quoted",
        input: { q: "quoted" },
      },
    ],
  });
  return { stepped, steps, messages, old };
}

test("every call the model made is graded once, or listed as refused", async () => {
  const report = await checkProperty(
    (draw) => {
      const calls = drawCalls(draw);
      const { stepped, steps, messages, old } = drawConversation(draw, calls);
      draw.note(JSON.stringify({ steps, messages }));

      const graded = extractToolCallsFromConversation({ steps, messages });
      const expected = [
        ...stepped,
        ...calls.filter((call) => !stepped.includes(call)),
      ]
        .filter(({ fate }) => !UNGRADED.includes(fate))
        .map(({ id, name, input, fate }): ProjectedToolCall => ({
          toolName: name,
          arguments: input,
          toolCallId: id,
          ...(fate === "inexact" ? { inexactArguments: true } : {}),
        }))
        .concat(old ? [{ toolName: "old", arguments: {} }] : []);
      if (!isDeepStrictEqual(graded, expected)) return "wrong calls graded";

      const refusals = calls.filter(({ fate }) => REFUSED.includes(fate));
      if (
        !isDeepStrictEqual(
          extractRefusedToolCalls(messages),
          refusals.map(({ id, name, input }) => ({
            toolCallId: id,
            toolName: name,
            arguments: input,
            reason: `no ${id}`,
          })),
        )
      ) {
        return "wrong refusals";
      }

      const blocked = new Set(
        calls.filter((c) => c.fate === "blocked").map((c) => c.id),
      );
      const allowed = extractToolCallsExcludingPolicyBlocks(
        { steps, messages },
        blocked,
      );
      if (
        !isDeepStrictEqual(
          allowed,
          expected.filter((call) => !blocked.has(call.toolCallId ?? "")),
        )
      ) {
        return "a blocked call was graded";
      }

      // Reading the conversation in two passes gives what one pass gives.
      const cut = draw.choice(messages.length);
      const early = extractToolCallsFromConversation({
        messages: messages.slice(0, cut),
      });
      const all = extractToolCallsFromConversation({ messages });
      const before = [...early];
      if (!isDeepStrictEqual(mergeToolCalls(early, all), all))
        return "two passes differ from one";
      if (!isDeepStrictEqual(early, before)) return "changed the first pass";
      if (old && blocked.size > 0) draw.saw("old and blocked");
      if (old && refusals.length > 0) draw.saw("old and refused");
      if (stepped.length > 0 && refusals.length > 0) draw.saw("mixed");
      if (
        new Set(all.map((c) => c.toolName + JSON.stringify(c.arguments))).size <
        all.length
      ) {
        draw.saw("lookalikes");
      }
    },
    { runs: 4000, seed: 111 },
  );
  expect(report.saw["old and blocked"]).toBeGreaterThan(100);
  expect(report.saw["old and refused"]).toBeGreaterThan(100);
  expect(report.saw.mixed).toBeGreaterThan(200);
  expect(report.saw.lookalikes).toBeGreaterThan(200);
});

test("without ids, a call is known by its tool and arguments", async () => {
  await checkProperty(
    (draw) => {
      const seen = () => ({
        toolName: draw.pick(["search", "x"]),
        args: draw.pick([{}, { q: "x" }, { q: "y" }]),
      });
      const inSteps = draw.list(4, seen);
      const inMessages = draw.list(4, seen);
      const calls = extractToolCallsFromConversation({
        steps: [{ toolCalls: [null, {}, ...inSteps] }, null, {}],
        messages: [
          null,
          { role: "user", content: inMessages },
          {
            role: "assistant",
            content: [
              null,
              "text",
              { type: "tool-call", args: {} },
              ...inMessages.map((c) => ({ type: "tool-call", ...c })),
            ],
            toolCalls: [null, { args: {} }],
          },
        ],
      });
      const key = (name: string, args: unknown) => name + JSON.stringify(args);
      const got = calls.map((call) => key(call.toolName, call.arguments));
      const all = [...inSteps, ...inMessages].map((call) =>
        key(call.toolName, call.args),
      );
      draw.note(JSON.stringify(all));
      if (!isDeepStrictEqual(got, [...new Set(all)])) return "wrong calls";
      if (calls.some((call) => "toolCallId" in call)) return "made up an id";
    },
    { runs: 1000, seed: 112 },
  );
});
