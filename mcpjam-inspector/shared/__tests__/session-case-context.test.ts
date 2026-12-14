import { describe, expect, it } from "vitest";
import { compileSessionCase } from "@mcpjam/sdk/contract";
import { renderUserContextText, USER_CONTEXT_LABELS, type UserContextKind } from "../user-context-message";

describe("compileSessionCase and the chat's context blocks", () => {
  it("never turns context the chat adds on the user's side into a prompt", () => {
    // A subject can hold brackets: the header runs to the last one.
    for (const subject of ["flights", "flights [QA]"]) {
      for (const kind of Object.keys(USER_CONTEXT_LABELS) as UserContextKind[]) {
        const text = renderUserContextText({ kind, subject, body: "{\"selected\":\"LA2045\"}" });
        const compiled = compileSessionCase({
          title: "t",
          messages: [
            { role: "user", content: "Book me a flight" },
            { role: "user", content: [{ type: "text", text }] },
          ],
        });
        expect(compiled.case.steps.filter((step) => step.kind === "prompt"), `${kind}: ${subject}`).toHaveLength(1);
      }
    }
  });
});
