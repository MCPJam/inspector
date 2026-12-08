import { describe, expect, it } from "vitest";
import { observeCheckoutLinks } from "../checkout-links.js";

describe("checkout links in MCP results", () => {
  it("finds an upgrade link at the end of a sentence", () => {
    const evidence = { inspectedResponses: 0, responsesWithCandidate: 0 };
    observeCheckoutLinks(evidence, {
      isError: true,
      content: [{ type: "text", text: "Upgrade at https://example.com/upgrade." }],
    });
    expect(evidence).toEqual({ inspectedResponses: 1, responsesWithCandidate: 1 });
  });

  it("finds a checkout link only present in an embedded text resource", () => {
    const evidence = { inspectedResponses: 0, responsesWithCandidate: 0 };
    observeCheckoutLinks(evidence, {
      content: [
        {
          type: "resource",
          resource: {
            uri: "file:///plan.md",
            mimeType: "text/markdown",
            text: "[Checkout](https://example.com/checkout?session=opaque)",
          },
        },
      ],
    });
    expect(evidence).toEqual({ inspectedResponses: 1, responsesWithCandidate: 1 });
  });
});
