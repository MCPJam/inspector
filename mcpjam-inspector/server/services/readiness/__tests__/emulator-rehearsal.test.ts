import { build } from "esbuild";
import { chromium } from "playwright";
import { describe, expect, it } from "vitest";
import { isChromiumInstalled } from "../../../utils/mcp-app-browser-harness.js";
import { rehearseVisibleResult, WidgetNetworkObservation } from "../../../utils/browser-harness/reviewer-rehearsal.js";
import {
  runEmulatorReviewerCase,
  reviewerScope,
  validateRehearsalOutput,
  visibleReviewerText,
  type RehearsalCollection,
} from "../emulator-rehearsal.js";

const browserAvailable = await isChromiumInstalled();

describe("reviewer emulator checks", () => {
  it.skipIf(!browserAvailable)("labels the recorded reviewer frame and redacts its result", async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const marker = "private-marker-641";
      const state = await rehearseVisibleResult(page, "read_fixture", marker, async () => ({ text: marker, successful: true }));
      expect(state).toBe("passed");
      expect(await page.getByRole("heading").innerText()).toBe("MCPJam emulator · Reviewer rehearsal");
      expect(await page.locator("body").innerText()).not.toContain(marker);
    } finally {
      await browser.close();
    }
  });

  it("validates only structuredContent against a declared output schema", () => {
    const schema = {
      type: "object",
      required: ["count"],
      properties: { count: { type: "integer" } },
    };
    expect(
      validateRehearsalOutput(schema, {
        structuredContent: { count: 3 },
        _meta: { arbitrary: true },
      }),
    ).toBe("passed");
    expect(
      validateRehearsalOutput(schema, { structuredContent: { count: "3" } }),
    ).toBe("failed");
    expect(validateRehearsalOutput(schema, { _meta: { count: 3 } })).toBe(
      "failed",
    );
    expect(validateRehearsalOutput(undefined, { _meta: {} })).toBe(
      "not-applicable",
    );
    expect(
      validateRehearsalOutput(
        { ...schema, $schema: "https://example.invalid/dialect" },
        {},
      ),
    ).toBe("unverified");
    expect(
      visibleReviewerText(
        {
          content: [{ type: "text", text: "Known" }],
          structuredContent: { count: 5 },
        },
        "claude",
      ),
    ).toBe("Known");
    expect(
      visibleReviewerText({
        structuredContent: { reviewer: "Blue" },
        _meta: { secret: "hidden" },
      }),
    ).toBe("Blue");
  });

  it("uses the selected client preference for conflicting answers without a widget", () => {
    const result = {
      content: [{ type: "text", text: "Blue" }],
      structuredContent: { color: "Green" },
      _meta: { color: "Private" },
    };
    expect(visibleReviewerText(result, "openai")).toBe("Green");
    expect(visibleReviewerText(result, "claude")).toBe("Blue");
    expect(visibleReviewerText({ content: result.content }, "openai")).toBe("Blue");
  });

  it("keeps origins and checks the applicable CSP directive", () => {
    const monitor = new WidgetNetworkObservation();
    monitor.begin();
    monitor.record("fetch", "https://api.example.invalid/data?private=abc");
    monitor.record("image", "https://cdn.example.invalid/private-file");
    const result = monitor.finish(
      {
        resource_domains: ["https://*.example.invalid", "https://idle.invalid"],
      },
      true,
    );
    expect(result.complete).toBe(true);
    expect(result.violations).toEqual([
      { directive: "connect", origin: "https://api.example.invalid" },
    ]);
    expect(result.unused).toEqual([
      { directive: "resource", origin: "https://idle.invalid" },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/private/);
  });

  it("distinguishes anonymous, organization-only and individual identity evidence", () => {
    expect(reviewerScope(true)).toBe("anonymous");
    expect(
      reviewerScope(false, {
        outcome: "verified",
        expected: { organization: "blue" },
        observed: { organization: "blue" },
      }),
    ).toBe("organization");
    expect(
      reviewerScope(false, {
        outcome: "verified",
        expected: { identity: "A" },
        observed: { identity: "B" },
      }),
    ).toBe("unverified");
  });

  it.skipIf(!browserAvailable)(
    "reads and renders the selected template with the same reviewer session and observes a directive mismatch in Chromium",
    async () => {
      const bundle = await build({
        stdin: {
          contents: `import { App } from "@modelcontextprotocol/ext-apps";
        const app = new App({ name: "fixture", version: "1.0.0" });
        app.ontoolresult = () => { const el = document.createElement("p"); el.textContent = "Fixture result"; document.body.appendChild(el);
          void fetch("https://127.0.0.1:43140/data").catch(() => {}); };
        void app.connect();`,
          resolveDir: process.cwd(),
        },
        bundle: true,
        format: "iife",
        platform: "browser",
        minify: true,
        write: false,
      });
      const uri = "ui://example/widget";
      const collection: RehearsalCollection = { widgets: [] };
      const methods: string[] = [];
      let repaired = false;
      const fetchFn: typeof fetch = async (_url, init) => {
        const { method, id } = JSON.parse(String(init?.body));
        methods.push(method);
        expect(new Headers(init?.headers).get("mcp-session-id")).toBe(
          "fixture-session",
        );
        const result =
          method === "tools/call"
            ? {
                content: [{ type: "text", text: "Blue" }],
                structuredContent: repaired ? { count: 1, color: "Blue" } : { count: "bad" },
                _meta: { local: 5 },
              }
            : {
                contents: [
                  {
                    uri,
                    mimeType: "text/html;profile=mcp-app",
                    text:
                      "<html><body><script>" +
                      bundle.outputFiles[0].text +
                      "</script></body></html>",
                    _meta: {
                      ui: {
                        csp: {
                          ...(repaired
                            ? {
                                connectDomains: [
                                  "https://127.0.0.1:43140",
                                ],
                              }
                            : {
                                resourceDomains: [
                                  "https://127.0.0.1:43140",
                                ],
                              }),
                        },
                      },
                    },
                  },
                ],
              };
        return Response.json({ id, jsonrpc: "2.0", result });
      };
      const run = () =>
        runEmulatorReviewerCase({
          testCase: {
            tool: "show",
            id: "draw",
            kind: "valid",
            expectedVisibleValue: "Blue",
          },
          tool: {
            name: "show",
            annotations: { readOnlyHint: true },
            _meta: { ui: { resourceUri: uri } },
            outputSchema: {
              type: "object",
              properties: { count: { type: "integer" } },
            },
          },
          args: {},
          capture: [],
          id: 18,
          sessionId: "fixture-session",
          dial: { enteredUrl: "https://fixture.invalid/mcp", fetchFn },
          scope: "anonymous",
          signal: new AbortController().signal,
          selected: true,
          collection,
        });
      await run();
      expect(methods).toEqual(["tools/call", "resources/read"]);
      expect(collection.widgets[0]?.renderStatus).toBe("rendered");
      expect(collection.widgets[0]).toMatchObject({
        outputSchema: "failed",
        // ChatGPT selects the JSON, which lacks the expected color until repaired.
        withoutWidget: "failed",
        network: {
          violations: [
            { directive: "connect", origin: "https://127.0.0.1:43140" },
          ],
        },
      });
      repaired = true;
      await run();
      expect(methods).toEqual([
        "tools/call",
        "resources/read",
        "tools/call",
        "resources/read",
      ]);
      expect(collection.widgets[1]).toMatchObject({
        outputSchema: "passed",
        withoutWidget: "passed",
        network: {
          observed: [
            { directive: "connect", origin: "https://127.0.0.1:43140" },
          ],
          violations: [],
        },
      });
    },
    90_000,
  );

  it.skipIf(!browserAvailable)(
    "calls exactly the selected tool from a signed-out emulator and captures media without persisting raw result data",
    async () => {
      const collection: RehearsalCollection = { widgets: [] };
      let calls = 0;
      let screenshot = 0;
      let recording = 0;
      collection.saveMedia = async (_, media) => {
        screenshot = media.screenshot.length;
        recording = media.recording?.length ?? 0;
        return { media: [] };
      };
      const input = {
        testCase: {
          tool: "whoami",
          id: "read-reviewer",
          kind: "valid" as const,
          expectedVisibleValue: "Review Org",
        },
        tool: { name: "whoami", annotations: { readOnlyHint: true } },
        args: {},
        capture: [],
        id: 10,
        dial: {
          enteredUrl: "https://review.invalid/mcp",
          mcpHeaders: { authorization: "Bearer disposable" },
          fetchFn: async (_url: RequestInfo | URL, init?: RequestInit) => {
            calls++;
            expect(new Headers(init?.headers).get("authorization")).toBe(
              "Bearer disposable",
            );
            expect(JSON.parse(String(init?.body))).toMatchObject({
              method: "tools/call",
              params: { name: "whoami", arguments: {} },
            });
            return Response.json({
              jsonrpc: "2.0",
              id: 10,
              result: {
                content: [{ type: "text", text: "Review Org" }],
                _meta: { componentOnly: "private-rehearsal" },
              },
            });
          },
        },
        signal: new AbortController().signal,
        scope: "organization" as const,
        collection,
        selected: true,
      };
      const call = await runEmulatorReviewerCase(input);
      expect(call.result?.isError).toBe(false);
      expect(calls).toBe(1);
      expect(collection.selected).toMatchObject({
        status: "passed",
        redactedResult: { expectedValueMatched: true, toolReturnedError: false },
        scope: "organization",
        engine: "mcpjam-emulator",
        caseId: "read-reviewer",
      });
      expect(JSON.stringify(collection)).not.toMatch(
        /private-rehearsal|Review Org|Bearer/,
      );
      expect(screenshot).toBeGreaterThan(0);
      expect(recording).toBeGreaterThan(0);
      const fixed = {
        ...input.testCase,
        expectedVisibleValue: "private-rehearsal",
      };
      await runEmulatorReviewerCase({ ...input, testCase: fixed });
      expect(collection.selected).toMatchObject({ status: "failed", redactedResult: { expectedValueMatched: false, toolReturnedError: false } });
      expect(calls).toBe(2);
    },
    90_000,
  );
});
