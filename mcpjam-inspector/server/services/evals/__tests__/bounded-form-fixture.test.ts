import { expect, it } from "vitest";
import { type MrtrInputCollector } from "@mcpjam/sdk";
import {
  collectBoundedEvalForm,
  type BoundedFormCall,
} from "../bounded-form-fixture.js";

const schema = {
  type: "object",
  properties: { seat: { type: "string", enum: ["window", "aisle"] } },
  required: ["seat"],
} as const;
const tool = "choose_seat";
const message = "Which seat?";
function question(): Parameters<MrtrInputCollector>[0] {
  return {
    state: {
      opId: "reservation",
      method: "tools/call",
      originalParams: { name: tool },
      round: 0,
      maxRounds: 3,
      pendingInputRequests: {},
    },
    inputRequests: {
      q: {
        method: "elicitation/create",
        params: {
          message,
          requestedSchema: {
            type: "object",
            properties: {
              seat: { type: "string", enum: [...schema.properties.seat.enum] },
            },
            required: ["seat"],
          },
        },
      },
    },
  };
}
const scope = (): BoundedFormCall => ({ server: "Flights", tool });
const saved = {
  server: "Flights",
  tool,
  message,
  action: "accept" as const,
  content: { seat: "window" },
};

it("matches the frozen case and validates form values without resolving secrets", async () => {
  const call = scope();
  const ask = question();
  expect(await collectBoundedEvalForm(call, [saved], ask)).toEqual({
    q: { action: "accept", content: { seat: "window" } },
  });
  await expect(collectBoundedEvalForm(call, [saved], ask)).rejects.toThrow(
    "one form",
  );
  for (const seat of ["door", "{{secret:AUTH}}"]) {
    await expect(
      collectBoundedEvalForm(scope(), [{ ...saved, content: { seat } }], ask),
    ).rejects.toThrow("non-secret");
  }
  await expect(
    collectBoundedEvalForm(scope(), [{ ...saved, server: "Other" }], ask),
  ).rejects.toThrow("matching");
});
it("passes an explicit decline or cancellation and rejects an aborted wait or URL authorization", async () => {
  for (const action of ["decline", "cancel"] as const) {
    expect(
      await collectBoundedEvalForm(scope(), [{ tool, action }], question()),
    ).toEqual({ q: { action } });
  }
  await expect(
    collectBoundedEvalForm(scope(), [saved], {
      ...question(),
      signal: AbortSignal.abort(),
    }),
  ).rejects.toThrow();
  const ask = question();
  await expect(
    collectBoundedEvalForm(scope(), [saved], {
      ...ask,
      inputRequests: { ...ask.inputRequests, other: ask.inputRequests.q! },
    }),
  ).rejects.toThrow("one form");
  await expect(
    collectBoundedEvalForm(scope(), [saved], {
      ...ask,
      inputRequests: {
        q: {
          method: "elicitation/create",
          params: {
            mode: "url",
            message,
            url: "https://example.com/authorize",
            elicitationId: "only-in-browser",
          },
        },
      },
    }),
  ).rejects.toThrow("core MCP form");
});
