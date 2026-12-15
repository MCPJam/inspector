import { scriptedStepSchema, type ElementLocator } from "@/shared/scripted-steps";

/** What `chatSessions:recordBrowserArtifacts` takes in one call (its per-call cap). */
export const MAX_APP_STEPS_PER_WRITE = 120;

/**
 * A person's click or typing in a Playground app, as the session stores it
 * (a browser interaction step). Typing that read as a secret arrives from the
 * app's recorder as `{{secret:?}}`, never as the value.
 */
export interface PersonAppStep {
  actor: "person";
  toolCallId: string;
  toolName: string;
  stepIndex: number;
  action: "left_click" | "double_click" | "right_click" | "type";
  text?: string;
  locator: ElementLocator;
  /** Since the app's previous step, or since its recorder started. */
  elapsedMs: number;
  ts: number;
}

const CLICKS = { left: "left_click", double: "double_click", right: "right_click" } as const;

/**
 * Numbers each app's steps from 0 and times them. The recorder's message comes
 * from inside the app's iframe, so anything that isn't a click or typing on a
 * readable locator is ignored.
 */
export function createAppStepClock(now: () => number = Date.now) {
  const apps = new Map<string, { next: number; at: number }>();
  return {
    started(toolCallId: string) {
      if (!apps.has(toolCallId)) apps.set(toolCallId, { next: 0, at: now() });
    },
    step(toolCallId: string, toolName: string, raw: unknown): PersonAppStep | undefined {
      const parsed = scriptedStepSchema.safeParse(raw);
      if (!parsed.success) return undefined;
      const step = parsed.data;
      if (step.kind !== "click" && step.kind !== "type") return undefined;
      const ts = now();
      const app = apps.get(toolCallId) ?? { next: 0, at: ts };
      apps.set(toolCallId, { next: app.next + 1, at: ts });
      return {
        actor: "person", toolCallId, toolName, stepIndex: app.next,
        action: step.kind === "type" ? "type" : CLICKS[step.clickType ?? "left"],
        ...(step.kind === "type" && { text: step.text }),
        locator: step.target, elapsedMs: ts - app.at, ts,
      };
    },
  };
}
