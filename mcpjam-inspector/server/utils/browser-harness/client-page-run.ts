import type { Page } from "playwright";
import type { ClientIntent, IntentReceipt, SessionView } from "../../../shared/client-session/types";
import type { HarnessPresentation } from "../../../shared/unattended-workspace";

/**
 * The run page on the client page (`client-page-swarms`): what the harness
 * sends the page and what it takes back. The page bundle shares the types and
 * the refusal; the rest is the harness's side.
 */

/** What the page draws: the session's view for the model's page, and the run's look. */
export interface ClientPageFrame {
  view: SessionView;
  presentation: HarnessPresentation;
}

/** One App as the harness admitted it: its document and the proxy at its own origin. */
export interface ClientPageApp {
  toolName: string;
  serverId: string;
  resourceUri?: string;
  html: string;
  csp?: { connectDomains?: string[]; resourceDomains?: string[]; frameDomains?: string[] };
  permissions?: Record<string, unknown>;
  toolInput?: Record<string, unknown>;
  toolOutput?: unknown;
  proxy: { url: string; htmlSha256: string };
}

/** Why the page refuses an App whose view would share the run page's origin. */
export const SHARED_ORIGIN_REFUSAL =
  "The run page refused to open this App because it had no origin of its own.";

/** The client page could not start, so the run stops rather than show another page. */
export class ClientPageSetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClientPageSetupError";
  }
}

const REFUSED: IntentReceipt = { ok: false, reason: "denied-by-policy" };

/**
 * Admits one intent the model's page dispatches. The page acts as the person,
 * so it refuses while a model action runs, and it never makes a decision:
 * the persona or script makes that on the run's decision page.
 */
export function admitPageIntent(
  payload: unknown,
  state: {
    /** The call came from the run page's own document, not an App frame. */
    fromPage: boolean;
    acting: boolean;
    workspaceId: string | undefined;
  },
): { intent: ClientIntent } | { refused: IntentReceipt } {
  if (!state.fromPage || state.acting || !payload || typeof payload !== "object") return { refused: REFUSED };
  const { workspaceId, intent } = payload as { workspaceId?: unknown; intent?: unknown };
  if (!state.workspaceId || workspaceId !== state.workspaceId) return { refused: REFUSED };
  if (!intent || typeof intent !== "object" || typeof (intent as { kind?: unknown }).kind !== "string" ||
      "request" in intent) return { refused: REFUSED };
  return { intent: intent as ClientIntent };
}

/** The session a run's client page draws and acts through. */
export interface ClientPageSession {
  /** The view for the model's page, with every decision drawn inert. */
  view(): SessionView;
  dispatch(intent: ClientIntent): Promise<IntentReceipt>;
}

type AdmittedApp = Omit<ClientPageApp, "csp" | "proxy"> & {
  cspMeta?: { connect_domains?: string[]; resource_domains?: string[]; frame_domains?: string[] };
};

/** The harness's side of a run's client page. */
export function clientPageRun(session: ClientPageSession, presentation: () => HarnessPresentation) {
  const frame = (): ClientPageFrame => ({ view: session.view(), presentation: presentation() });
  return {
    /** Draws the latest view; a page that can't load fails the run's setup. */
    async show(page: Page): Promise<void> {
      // As JSON: Playwright's types for the view's messages run too deep, as do the page's.
      const failure = await page.evaluate((json) =>
        (globalThis as typeof globalThis & { __mcpjamHarness: { showClientPage?: (frame: ClientPageFrame) => string | undefined } })
          .__mcpjamHarness.showClientPage?.(JSON.parse(json)), JSON.stringify(frame()));
      if (failure) throw new ClientPageSetupError(failure);
    },
    /**
     * What the page needs to show an App whose sandbox proxy the harness
     * serves at `proxy`, as the JSON its `renderWidget` reads.
     */
    render(input: AdmittedApp, proxy: ClientPageApp["proxy"]): string {
      const { toolName, serverId, resourceUri, html, cspMeta, permissions, toolInput, toolOutput } = input;
      const csp = cspMeta && {
        connectDomains: cspMeta.connect_domains, resourceDomains: cspMeta.resource_domains, frameDomains: cspMeta.frame_domains,
      };
      const app: ClientPageApp = { toolName, serverId, resourceUri, html, csp, permissions, toolInput, toolOutput, proxy };
      return JSON.stringify({ frame: frame(), app });
    },
    /** The `__mcpjamSessionDispatch` binding: the run adapter's dispatch, for an intent the page may send. */
    dispatch(payload: unknown, state: { fromPage: boolean; acting: boolean }): Promise<IntentReceipt> {
      const admitted = admitPageIntent(payload, { ...state, workspaceId: presentation().sharedWorkspace?.id });
      return "refused" in admitted ? Promise.resolve(admitted.refused) : session.dispatch(admitted.intent);
    },
  };
}
export type ClientPageRun = ReturnType<typeof clientPageRun>;
