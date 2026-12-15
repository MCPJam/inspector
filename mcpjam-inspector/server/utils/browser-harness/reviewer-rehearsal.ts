import type { Page } from "playwright";
import type {
  EmulatorCheckState,
  EmulatorWidgetReceipt,
  WidgetCspMeta,
  WidgetDomainObservation,
} from "@mcpjam/sdk";
import { cspSourceMatchesUrl } from "./view-policy.js";

type Directive = WidgetDomainObservation["directive"];
function directive(type: string): Directive | undefined {
  if (/^(xhr|fetch|websocket|eventsource|ping|connect-src)$/i.test(type))
    return "connect";
  if (/^(document|frame-src|child-src)$/i.test(type)) return "frame";
  if (
    /^(script|stylesheet|image|media|font|texttrack|manifest|script-src(?:-elem)?|style-src(?:-elem)?|img-src|media-src|font-src)$/i.test(
      type,
    )
  )
    return "resource";
  return undefined;
}

export class WidgetNetworkObservation {
  private observations = new Map<string, WidgetDomainObservation>();
  private incomplete = false;
  private active = false;

  begin() {
    this.active = true;
    this.incomplete = false;
    this.observations.clear();
  }

  record(type: string, rawUrl: string) {
    if (!this.active || !/^(https?|wss?):\/\//i.test(rawUrl)) return;
    const url = URL.parse(rawUrl);
    if (
      !url ||
      url.hostname.endsWith(".mcpjam-app.invalid") ||
      url.hostname.endsWith(".mcpjam-view.invalid")
    )
      return;
    const category = directive(type);
    if (!category) {
      this.incomplete = true;
      return;
    }
    const key = category + "|" + url.origin;
    if (!this.observations.has(key) && this.observations.size === 50) {
      this.incomplete = true;
      return;
    }
    this.observations.set(key, { directive: category, origin: url.origin });
  }

  async listen(page: Page) {
    // Chromium reports CSP denials even if the network stack never sends a request.
    const cdp = await page.context().newCDPSession(page);
    cdp.on("Network.requestWillBeSent", (event) =>
      this.record(event.type ?? "", event.request.url),
    );
    cdp.on("Network.webSocketCreated", (event) =>
      this.record("websocket", event.url),
    );
    cdp.on("Audits.issueAdded", ({ issue }) => {
      const info = issue.details.contentSecurityPolicyIssueDetails;
      if (info?.blockedURL)
        this.record(info.violatedDirective, info.blockedURL);
    });
    await Promise.all([cdp.send("Network.enable"), cdp.send("Audits.enable")]);
  }

  finish(
    policy: WidgetCspMeta | undefined,
    rendered: boolean,
  ): NonNullable<EmulatorWidgetReceipt["network"]> {
    this.active = false;
    const observed = [...this.observations.values()];
    const allowed = {
      connect: policy?.connect_domains ?? [],
      resource: policy?.resource_domains ?? [],
      frame: policy?.frame_domains ?? [],
    };
    const violations = observed.filter(
      ({ directive, origin }) =>
        !allowed[directive].some((source) =>
          cspSourceMatchesUrl(source, new URL(origin)),
        ),
    );
    const unused = (["connect", "resource", "frame"] as const).flatMap(
      (directive) =>
        allowed[directive]
          .filter(
            (source) =>
              !observed.some(
                (row) =>
                  row.directive === directive &&
                  cspSourceMatchesUrl(source, new URL(row.origin)),
              ),
          )
          .map((origin) => ({ directive, origin })),
    );
    return {
      complete: rendered && !this.incomplete,
      observed,
      violations,
      unused,
    };
  }
}

/** This binding runs exactly one predetermined call. No frame supplies a tool or arguments. */
export async function rehearseVisibleResult(
  page: Page,
  tool: string,
  expected: string | undefined,
  invoke: () => Promise<{ text: string; successful: boolean }>,
) {
  const frame = page.mainFrame();
  const host = frame.url();
  let used = false;
  await page.exposeBinding("__mcpjamReadinessCase", async (source) => {
    if (source.frame !== frame || source.frame.url() !== host || used)
      throw new Error("This reviewer case has already run.");
    used = true;
    return invoke();
  });
  return page.evaluate(
    async ({ tool, expected }): Promise<EmulatorCheckState> => {
      const title = document.createElement("h1");
      title.textContent = "MCPJam emulator · Reviewer rehearsal";
      const label = document.createElement("p");
      label.textContent = tool + " · Widget hidden";
      const observation = document.createElement("p");
      observation.textContent = "Running the selected case…";
      document.body.replaceChildren(title, label, observation);
      const host: typeof window & {
        __mcpjamReadinessCase?: () => Promise<{ text: string; successful: boolean }>;
      } = window;
      if (typeof host.__mcpjamReadinessCase !== "function") {
        observation.textContent = "The emulator could not connect to the selected reviewer case.";
        return "unverified";
      }
      const result = await host.__mcpjamReadinessCase();
      const state =
        !result.successful || !expected
          ? "unverified"
          : result.text.includes(expected)
            ? "passed"
            : "failed";
      observation.textContent =
        state === "passed"
          ? "The expected value was visible without opening a widget."
          : state === "failed"
            ? "The expected value was missing from the model-visible result."
            : "The expected value could not be verified.";
      return state;
    },
    { tool, expected },
  );
}
