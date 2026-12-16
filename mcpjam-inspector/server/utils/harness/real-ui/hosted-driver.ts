/**
 * The hosted driver: the conversation browser's command API
 * (`POST /v1/chat-sessions/:id/browser/command`), the same commands an agent
 * sends, so the hosted browser keeps its lease, its ledger and the person's
 * ability to take over.
 *
 * Two limits follow from that API. It runs no script in the page, so
 * `evaluate` is unsupported and a page module reads what it needs from the
 * page itself. And an `unknown` outcome may or may not have run, so it is
 * raised as `unknown_outcome` and never retried here: a send that ends that
 * way is settled by reading the chat, not by sending again.
 */
import type {
  BrowserAgentCommand,
  BrowserAgentResult,
} from "@/shared/browser-agent-contract";
import {
  PageDriverError,
  assertOnSites,
  pollUntil,
  type PageDriver,
  type PageDriverErrorCode,
  type PageScreenshot,
} from "./page-driver.js";

/**
 * What the web-client runtime adds to a command, beyond the published agent
 * contract: `caret: "end"` on a `type` at a selector adds the text after what
 * the field holds instead of replacing it.
 */
export type BrowserCommandExtras = { caret?: "end" };

/** Sends one command; the caller supplies the session and its credentials. */
export type BrowserCommandTransport = (
  command: BrowserAgentCommand,
  extras?: BrowserCommandExtras,
) => Promise<BrowserAgentResult>;

type Executed = Extract<BrowserAgentResult, { status: "executed" }>;

/**
 * The driver's code for a command that was refused or a read that failed. A
 * person holding the browser gets its own code because the turn can wait for
 * them; anything else is a plain failure, never an element that is absent.
 */
function failureCode(code: string | undefined): PageDriverErrorCode {
  if (code === "origin_not_allowed") return "site_blocked";
  if (code === "lease_held" || code === "lease_parked") return "person_has_browser";
  return "failed";
}

export function createHostedPageDriver(
  send: BrowserCommandTransport,
  options: {
    sites: readonly string[];
    /**
     * The page's picture from the browser itself: the command API hands back
     * an artifact's id, not its bytes.
     */
    screenshot?: () => Promise<PageScreenshot>;
    /** The browser presses a key on the element a selector names. Off by default. */
    pressesOnElement?: boolean;
    /** The browser adds text at the end of a field. Off by default. */
    typesAtEnd?: boolean;
  },
): PageDriver {
  const pressesOnElement = options.pressesOnElement === true;
  const run = async (command: BrowserAgentCommand, extras?: BrowserCommandExtras): Promise<Executed> => {
    const result = await send(command, extras);
    if (result.status === "unknown") {
      throw new PageDriverError(
        "unknown_outcome",
        `The browser could not say whether ${command.op} ran.`,
      );
    }
    if (result.status === "refused") {
      throw new PageDriverError(failureCode(result.refusal.code), result.refusal.message);
    }
    return result;
  };
  const act = async (
    verb: "click" | "type" | "press",
    selector: string | undefined,
    value?: string,
    extras?: BrowserCommandExtras,
  ) => {
    const result = await run(
      {
        op: "act",
        verb,
        ...(selector ? { target: { selector } } : {}),
        ...(value !== undefined ? { value } : {}),
        observeAfter: "none",
      },
      extras,
    );
    if (!result.ok) {
      throw new PageDriverError(
        "not_found",
        result.error?.message ?? `The ${verb} found nothing to act on.`,
      );
    }
  };

  return {
    kind: "hosted",
    canEvaluate: false,
    // Reads and acts find their element with Playwright's engine in the browser.
    playwrightSelectors: true,
    pressesOnElement,
    async navigate(url) {
      assertOnSites(url, options.sites);
      const result = await run({ op: "navigate", url, observeAfter: "none" });
      if (!result.ok) {
        throw new PageDriverError("failed", result.error?.message ?? "The page did not open.");
      }
    },
    async url() {
      const result = await run({ op: "observe", mode: "url" });
      return result.page?.pageContent.url ?? "";
    },
    async evaluate() {
      throw new PageDriverError(
        "unsupported",
        "The hosted browser runs no script in the page.",
      );
    },
    waitFor: pollUntil,
    click: (selector) => act("click", selector),
    type: (selector, text) => act("type", selector, text),
    ...(options.typesAtEnd
      ? { typeAtEnd: (selector: string, text: string) => act("type", selector, text, { caret: "end" }) }
      : {}),
    async press(key, selector) {
      // A browser that presses only where focus is would send a key meant for
      // one element to another, so it is refused instead.
      if (selector && !pressesOnElement) {
        throw new PageDriverError("unsupported", `The hosted browser can't press ${key} on ${selector}.`);
      }
      await act("press", selector, key);
    },
    async readText(selector) {
      // The element's `innerText`, found by Playwright's engine in the
      // browser: the same element and text the Playwright driver reads.
      const result = await run({ op: "observe", mode: "text", rootSelector: selector });
      if (result.ok) return result.page?.pageContent.text?.trim();
      if (result.error?.code === "unknown_selector") return undefined;
      // Anything else is a read that failed, never an element that is absent.
      throw new PageDriverError(
        failureCode(result.error?.code),
        result.error?.message ?? "The browser could not read the page.",
      );
    },
    async pageText() {
      const result = await run({ op: "observe", mode: "text" });
      return result.ok ? (result.page?.pageContent.text ?? "") : "";
    },
    ...(options.screenshot ? { screenshot: options.screenshot } : {}),
    async pointer(action) {
      const target =
        "ref" in action.target
          ? { ref: action.target.ref }
          : { coordinates: [action.target.x, action.target.y] as [number, number] };
      const result = await run({
        op: "act",
        verb: action.verb,
        target,
        ...(action.verb === "scroll" ? { value: String(action.deltaY) } : {}),
        observeAfter: "none",
      });
      if (!result.ok) {
        throw new PageDriverError("not_found", result.error?.message ?? `The ${action.verb} found nothing to act on.`);
      }
    },
  };
}
