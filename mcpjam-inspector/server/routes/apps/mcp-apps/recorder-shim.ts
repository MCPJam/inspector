/// <reference lib="dom" />
// DOM types are for authoring only — these functions are serialized
// (`Function.toString()`) and run in the browser guest, never in Node.
/**
 * Tier 2 recorder — guest-injected click/type recorder for "Widget interaction
 * checks", and for every Playground app while `eval-recorded-cases` is on (so
 * a chat can be saved as a test case with its clicks). The widget renders in a
 * cross-origin sandboxed iframe, so the host can't read the guest DOM; instead
 * the sandbox proxy injects this shim INTO the guest (when `recordMode` is
 * on). The shim captures clicks/typing, builds an
 * `ElementLocator` bundle, and posts `recorder:step` out to the proxy, which
 * relays it to the host.
 *
 * `generateLocator` / `eventToStep` are written as **real testable functions**
 * (unit-tested in jsdom, round-tripped against the harness's
 * `resolveScriptedLocator` priority). `RECORDER_SHIM_JS` is their serialized
 * source (`Function.toString()`) wrapped in an IIFE — so the injected shim and
 * the tested code never drift. The functions MUST stay self-contained (no
 * module-scope refs; only each other + DOM globals) for serialization to work.
 */
import {
  SECRET_SHAPE_RULES,
  type SecretShapeRules,
} from "@/shared/log-scrubber";
import {
  MAX_SCRIPTED_STEP_TEXT_CHARS,
  type ElementLocator,
  type ScriptedStep,
  type StepAssertion,
} from "@/shared/scripted-steps";

/** Result of replaying one scripted step in the guest. Mirrors the harness's
 *  `ScriptedStepResult` (ok + reason), minus the screenshot/tool-call fields the
 *  headless run captures. `deferred` flags a step the shim can't judge alone
 *  (`widgetToolCalled`) so the host evaluates it against its own tool-call log. */
export interface ReplayStepResult {
  ok: boolean;
  reason?: string;
  deferred?: "widgetToolCalled";
}

/**
 * Build an `ElementLocator` from a clicked element. Priority mirrors the
 * harness's `resolveScriptedLocator` (testId → role+name → text → css) so a
 * recorded locator resolves to the same element in the headless harness at run
 * time. Self-contained: all helpers are inlined for `.toString()` serialization.
 */
export function generateLocator(
  el: Element,
  avoid?: (text: string) => boolean
): ElementLocator {
  const text = (s: string | null | undefined): string =>
    (s ?? "").replace(/\s+/g, " ").trim();
  // CSS.escape is present in real browsers (the guest); fall back for older
  // jsdom in tests. Self-contained so it survives `.toString()` serialization.
  const esc = (s: string): string =>
    typeof CSS !== "undefined" && CSS.escape
      ? CSS.escape(s)
      : s.replace(/["\\\]]/g, "\\$&");

  // A candidate locator is only trustworthy if it re-selects THIS exact element.
  // `resolveLocator` mirrors the harness's `resolveScriptedLocator`, so a
  // candidate that round-trips here resolves identically in the headless run.
  // When a higher-priority candidate (role+name, text) is ambiguous — it lands
  // on a sibling or a descendant (e.g. `text="🛒"` resolving to the wrong glyph)
  // — we skip it and fall through to the CSS path, which is built to be unique.
  // This is the general invariant that keeps record == replay, with no "is this
  // element interactive?" guessing. See the draft note for open refinements.
  const roundTripsTo = (candidate: ElementLocator): boolean => {
    try {
      return resolveLocator(candidate) === el;
    } catch {
      return false;
    }
  };

  // 1) testId — most stable, unless it would carry a secret out (`avoid`).
  const testId = el.getAttribute("data-testid");
  if (testId && !avoid?.(testId)) {
    const matches = el.ownerDocument.querySelectorAll(
      `[data-testid="${esc(testId)}"]`
    );
    const loc: ElementLocator = { testId };
    if (matches.length > 1) loc.nth = Array.prototype.indexOf.call(matches, el);
    return loc;
  }

  // 2) ARIA role (explicit or implicit) + accessible name.
  const implicitRole = (node: Element): string | undefined => {
    const tag = node.tagName.toLowerCase();
    if (tag === "button") return "button";
    if (tag === "a" && node.hasAttribute("href")) return "link";
    if (tag === "select") return "combobox";
    if (tag === "textarea") return "textbox";
    if (tag === "input") {
      const t = (node.getAttribute("type") || "text").toLowerCase();
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (t === "button" || t === "submit" || t === "reset") return "button";
      if (["text", "search", "email", "url", "tel", "password"].includes(t))
        return "textbox";
    }
    return undefined;
  };
  const accessibleName = (node: Element): string => {
    const aria = text(node.getAttribute("aria-label"));
    if (aria) return aria;
    const labelledby = node.getAttribute("aria-labelledby");
    if (labelledby) {
      const parts = labelledby
        .split(/\s+/)
        .map((id) => text(node.ownerDocument.getElementById(id)?.textContent))
        .filter(Boolean);
      if (parts.length) return parts.join(" ");
    }
    return text(node.textContent);
  };
  const role = el.getAttribute("role") || implicitRole(el);
  const roleName = role ? accessibleName(el) : "";
  // A name or text that would carry a secret out of the app (`avoid`) is never
  // used: the element is located by its CSS path instead.
  if (role && !(roleName && avoid?.(roleName))) {
    const name = roleName;
    const candidate: ElementLocator = {
      role: { role, ...(name ? { name } : {}) },
    };
    // Only accept role+name when it uniquely re-selects this element. A
    // container whose name resolves to a child, or a duplicate-named sibling,
    // falls through.
    if (roundTripsTo(candidate)) return candidate;
  }

  // 3) Visible text — accepted only when it round-trips to this exact element
  // (ambiguous/duplicate text falls through to the unique CSS path).
  const visible = text(el.textContent);
  if (visible && visible.length <= 80 && !avoid?.(visible)) {
    const candidate: ElementLocator = { text: visible };
    if (roundTripsTo(candidate)) return candidate;
  }

  // 4) CSS path fallback (id → nth-of-type chain), with nth if non-unique. An
  // id that would carry a secret out is left for the structural path.
  const cssPath = (node: Element): string => {
    if (node.id && !avoid?.(node.id)) return `#${esc(node.id)}`;
    const parts: string[] = [];
    let cur: Element | null = node;
    while (cur && cur.nodeType === 1 && parts.length < 5) {
      let sel = cur.tagName.toLowerCase();
      const parent: Element | null = cur.parentElement;
      if (parent) {
        const sameTag = Array.prototype.filter.call(
          parent.children,
          (c: Element) => c.tagName === cur!.tagName
        );
        if (sameTag.length > 1) {
          sel += `:nth-of-type(${
            Array.prototype.indexOf.call(sameTag, cur) + 1
          })`;
        }
      }
      parts.unshift(sel);
      if (cur.id) break;
      cur = parent;
    }
    return parts.join(" > ");
  };
  const css = cssPath(el);
  const cssMatches = el.ownerDocument.querySelectorAll(css);
  const loc: ElementLocator = { css };
  if (cssMatches.length > 1)
    loc.nth = Array.prototype.indexOf.call(cssMatches, el);
  return loc;
}

/**
 * Whether a field holds a secret by what it is called: it is a password, or
 * any of these reads as a secret by the log scrubber's key rules (`secrets`):
 * the field's name, id, autocomplete, aria-label or placeholder, the text of a
 * `<label for>` naming its id or of a `<label>` wrapping it, or the text of
 * the elements its `aria-labelledby` names. Self-contained for `.toString()`
 * serialization.
 */
export function readsAsSecretField(
  field: Element,
  secrets?: SecretShapeRules
): boolean {
  const readsAsSecretKey = (raw: string): boolean => {
    const key = raw.slice(0, 200).toLowerCase().replace(/[-_\s]/g, "");
    return (
      !!key &&
      !!secrets &&
      !secrets.allowedKeys.includes(key) &&
      (secrets.keySuffixes.some((word) => key.endsWith(word)) ||
        secrets.keySubstrings.some((word) => key.includes(word)))
    );
  };
  const doc = field.ownerDocument;
  const id = field.getAttribute("id");
  const labels = [
    ...(id
      ? Array.from(doc.querySelectorAll("label")).filter(
          (label) => label.getAttribute("for") === id
        )
      : []),
    ...(field.closest("label") ? [field.closest("label")!] : []),
    ...(field.getAttribute("aria-labelledby") || "")
      .split(/\s+/)
      .filter(Boolean)
      .map((ref) => doc.getElementById(ref)),
  ].map((node) => node?.textContent || "");
  return (
    (field.getAttribute("type") || "").toLowerCase() === "password" ||
    ["name", "id", "autocomplete", "aria-label", "placeholder"].some((attr) =>
      readsAsSecretKey(field.getAttribute(attr) || "")
    ) ||
    labels.some(readsAsSecretKey)
  );
}

/**
 * Whether `text` holds a value this recording kept back as a secret. Spacing
 * is compared collapsed, as the text the recorder reads is. A value of four
 * characters or more counts anywhere in the text; a shorter one only as a
 * whole token, so a three-digit PIN still matches "Confirm 739" without every
 * label holding a "7" counting. Self-contained for `.toString()` serialization.
 */
export function holdsWithheld(
  text: string,
  keptBack: readonly string[]
): boolean {
  const norm = (s: string): string => s.replace(/\s+/g, " ").trim();
  const haystack = norm(text);
  if (!haystack) return false;
  return keptBack.some((raw) => {
    const value = norm(raw);
    if (!value) return false;
    if (value.length >= 4) return haystack.includes(value);
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, "u").test(
      haystack
    );
  });
}

/**
 * Map a DOM event to a scripted step, or null if it's not a recordable action.
 *
 * Typing becomes `{{secret:?}}` when the field reads as a secret
 * (`readsAsSecretField`) or the value is shaped like one. The check runs
 * here, in the app's iframe, so the value itself is never posted out.
 *
 * A locator never carries a secret either: a test id, role name, visible text
 * or id shaped like one, or holding a value this recording already kept back
 * (`keptBack`, which the caller keeps for the whole recording and which never
 * leaves the iframe; see `holdsWithheld`), is skipped for the element's
 * structural CSS path. That covers a field pre-filled with a key and an app
 * that shows a typed value on a button or in its attributes.
 */
export function eventToStep(
  event: Event,
  secrets?: SecretShapeRules,
  keptBack: string[] = []
): ScriptedStep | null {
  const target = event.target as Element | null;
  if (!target || target.nodeType !== 1) return null;
  const shaped = (s: string): boolean =>
    (secrets?.valueShapes ?? []).some(({ source, flags }) =>
      new RegExp(source, flags).test(s)
    );
  const avoid = (s: string): boolean => shaped(s) || holdsWithheld(s, keptBack);
  if (event.type === "click") {
    return { kind: "click", target: generateLocator(target, avoid) };
  }
  if (event.type !== "change") return null;
  const tag = target.tagName.toLowerCase();
  const inputType = (target.getAttribute("type") || "text").toLowerCase();
  // Only fields a person types into: a checkbox's change is its click.
  const untyped = [
    "checkbox", "radio", "button", "submit", "reset",
    "file", "image", "range", "color", "hidden",
  ].includes(inputType);
  if (tag !== "textarea" && (tag !== "input" || untyped)) return null;
  const value = (target as HTMLInputElement | HTMLTextAreaElement).value;
  const secret =
    readsAsSecretField(target, secrets) ||
    shaped(value) ||
    // The same secret typed again into an ordinary field stays kept back.
    holdsWithheld(value, keptBack);
  if (secret && value) keptBack.push(value);
  return {
    kind: "type",
    target: generateLocator(target, avoid),
    text: secret ? "{{secret:?}}" : value,
  };
}

/**
 * The text a clicked element shows, so a "Text visible" check picked from it
 * starts with what the person clicked rather than an empty field. Read from
 * `textContent`, whitespace collapsed, because that is the text the check
 * matches against in replay and in the headless run; `innerText` adds line
 * breaks between blocks that the check would then fail to find. Capped at the
 * check's text limit, which also bounds a click on a large container. Text
 * with a secret's shape (`secrets`), or holding a value this recording kept
 * back (`keptBack`), stays in the app, as typed secrets do. So does the text
 * of a field that reads as a secret (`readsAsSecretField`), clicked or inside
 * what was clicked: a textarea's text is its pre-filled value.
 * Self-contained for `.toString()` serialization.
 */
export function clickedText(
  el: Element,
  maxChars: number,
  secrets?: SecretShapeRules,
  keptBack: readonly string[] = []
): string {
  const fields = el.matches("textarea")
    ? [el]
    : Array.from(el.querySelectorAll("textarea"));
  if (fields.some((field) => readsAsSecretField(field, secrets))) return "";
  const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
  const secret =
    (secrets?.valueShapes ?? []).some(({ source, flags }) =>
      new RegExp(source, flags).test(text)
    ) ||
    // An app that echoes a value typed into a secret field, as a locator
    // would carry it out. Compared with spacing collapsed, as `text` is, so
    // a kept-back value with a newline or double space still matches.
    holdsWithheld(text, keptBack);
  return secret ? "" : text.slice(0, maxChars).trim();
}

/**
 * Resolve an `ElementLocator` back to a live element in the guest — the inverse
 * of `generateLocator`. Priority MUST mirror the harness's
 * `resolveScriptedLocator` (testId → role+name → text → css) and the recorder's
 * own `generateLocator`, so a locator recorded in the browser, replayed in the
 * browser, and run in the headless harness all resolve to the same element.
 * Self-contained (helpers inlined) for `.toString()` serialization.
 */
export function resolveLocator(locator: ElementLocator): Element | null {
  const doc = document;
  const norm = (s: string | null | undefined): string =>
    (s ?? "").replace(/\s+/g, " ").trim();
  const esc = (s: string): string =>
    typeof CSS !== "undefined" && CSS.escape
      ? CSS.escape(s)
      : s.replace(/["\\\]]/g, "\\$&");
  const pick = (list: Element[]): Element | null => {
    if (list.length === 0) return null;
    const n = locator.nth;
    if (n !== undefined) return list[n] ?? null;
    return list[0];
  };

  // 1) testId
  if (locator.testId) {
    const matches = Array.prototype.slice.call(
      doc.querySelectorAll(`[data-testid="${esc(locator.testId)}"]`)
    ) as Element[];
    return pick(matches);
  }

  // 2) role + accessible name (mirrors generateLocator's role derivation)
  if (locator.role) {
    const implicitRole = (node: Element): string | undefined => {
      const tag = node.tagName.toLowerCase();
      if (tag === "button") return "button";
      if (tag === "a" && node.hasAttribute("href")) return "link";
      if (tag === "select") return "combobox";
      if (tag === "textarea") return "textbox";
      if (tag === "input") {
        const t = (node.getAttribute("type") || "text").toLowerCase();
        if (t === "checkbox") return "checkbox";
        if (t === "radio") return "radio";
        if (t === "button" || t === "submit" || t === "reset") return "button";
        if (["text", "search", "email", "url", "tel", "password"].includes(t))
          return "textbox";
      }
      return undefined;
    };
    const accessibleName = (node: Element): string => {
      const aria = norm(node.getAttribute("aria-label"));
      if (aria) return aria;
      const labelledby = node.getAttribute("aria-labelledby");
      if (labelledby) {
        const parts = labelledby
          .split(/\s+/)
          .map((id) => norm(doc.getElementById(id)?.textContent))
          .filter(Boolean);
        if (parts.length) return parts.join(" ");
      }
      return norm(node.textContent);
    };
    const wantRole = locator.role.role;
    const wantName = locator.role.name;
    const exact = locator.role.exact === true;
    const matches = (
      Array.prototype.slice.call(doc.querySelectorAll("*")) as Element[]
    ).filter((el) => {
      const role = el.getAttribute("role") || implicitRole(el);
      if (role !== wantRole) return false;
      if (wantName === undefined) return true;
      const name = accessibleName(el);
      return exact
        ? name === wantName
        : name.toLowerCase().includes(wantName.toLowerCase());
    });
    return pick(matches);
  }

  // 3) visible text (getByText: substring, whitespace-normalized; prefer the
  // smallest matching element so we click the leaf, not a wrapping container).
  if (locator.text) {
    const want = norm(locator.text).toLowerCase();
    const matches = (
      Array.prototype.slice.call(doc.querySelectorAll("*")) as Element[]
    )
      .filter((el) => norm(el.textContent).toLowerCase().includes(want))
      .sort(
        (a, b) =>
          a.querySelectorAll("*").length - b.querySelectorAll("*").length
      );
    return pick(matches);
  }

  // 4) css
  if (locator.css) {
    const matches = Array.prototype.slice.call(
      doc.querySelectorAll(locator.css)
    ) as Element[];
    return pick(matches);
  }

  return null;
}

/**
 * Replay one scripted step against the live guest widget — the browser analog of
 * the harness's `runScriptedStep`. Action steps drive the widget with real DOM
 * events (so the user watches them); `assert` steps evaluate against the DOM.
 * `widgetToolCalled` is deferred to the host (the shim can't see tool calls).
 * Async so `wait` and post-action settling work. Self-contained for serialization.
 */
export async function runReplayStep(
  step: ScriptedStep
): Promise<ReplayStepResult> {
  const norm = (s: string | null | undefined): string =>
    (s ?? "").replace(/\s+/g, " ").trim();
  // Style/connectedness-based visibility — correct in both real browsers and
  // jsdom (which has no layout engine, so rect-based checks can't be used).
  // Catches display:none / visibility:hidden / opacity:0 / detached; Playwright's
  // headless check is stricter on size/occlusion, so rare edge cases may differ.
  const isVisible = (el: Element | null): boolean => {
    if (!el || !el.isConnected) return false;
    const view = el.ownerDocument.defaultView;
    const style = view ? view.getComputedStyle(el) : null;
    if (!style) return true;
    return (
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      style.opacity !== "0"
    );
  };
  const fire = (el: Element, type: string, init?: MouseEventInit): void => {
    el.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        view: window,
        ...(init || {}),
      })
    );
  };
  const setNativeValue = (
    el: HTMLInputElement | HTMLTextAreaElement,
    value: string
  ): void => {
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
  };

  const evaluateAssertion = (assertion: StepAssertion): ReplayStepResult => {
    if (assertion.type === "widgetToolCalled") {
      return { ok: true, deferred: "widgetToolCalled" };
    }
    if (assertion.type === "textVisible") {
      const want = norm(assertion.text).toLowerCase();
      const hit = (
        Array.prototype.slice.call(document.querySelectorAll("*")) as Element[]
      ).find(
        (el) =>
          norm(el.textContent).toLowerCase().includes(want) && isVisible(el)
      );
      return hit
        ? { ok: true }
        : { ok: false, reason: `text not visible: "${assertion.text}"` };
    }
    if (assertion.type === "elementVisible") {
      const el = resolveLocator(assertion.target);
      return isVisible(el)
        ? { ok: true }
        : { ok: false, reason: "element not visible" };
    }
    if (assertion.type === "elementHidden") {
      const el = resolveLocator(assertion.target);
      return el && isVisible(el)
        ? { ok: false, reason: "element is visible (expected hidden)" }
        : { ok: true };
    }
    // inputValue
    const el = resolveLocator(assertion.target) as
      | HTMLInputElement
      | HTMLTextAreaElement
      | null;
    if (!el) return { ok: false, reason: "input not found" };
    return el.value === assertion.equals
      ? { ok: true }
      : {
          ok: false,
          reason: `input value "${el.value}" ≠ "${assertion.equals}"`,
        };
  };

  try {
    switch (step.kind) {
      case "click": {
        const el = resolveLocator(step.target);
        if (!el) return { ok: false, reason: "element not found" };
        if (typeof (el as HTMLElement).scrollIntoView === "function")
          (el as HTMLElement).scrollIntoView({
            block: "center",
          } as ScrollIntoViewOptions);
        if (step.clickType === "double") {
          fire(el, "dblclick", { detail: 2 });
        } else if (step.clickType === "right") {
          fire(el, "contextmenu", { button: 2 });
        } else if (typeof (el as HTMLElement).click === "function") {
          (el as HTMLElement).click();
        } else {
          fire(el, "click");
        }
        return { ok: true };
      }
      case "type": {
        const el = resolveLocator(step.target) as
          | HTMLInputElement
          | HTMLTextAreaElement
          | null;
        if (!el) return { ok: false, reason: "input not found" };
        if (typeof (el as HTMLElement).focus === "function")
          (el as HTMLElement).focus();
        setNativeValue(el, step.text);
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return { ok: true };
      }
      case "key": {
        const target =
          (document.activeElement as Element | null) ?? document.body;
        target.dispatchEvent(
          new KeyboardEvent("keydown", { key: step.key, bubbles: true })
        );
        target.dispatchEvent(
          new KeyboardEvent("keyup", { key: step.key, bubbles: true })
        );
        return { ok: true };
      }
      case "scroll": {
        const amount = (step.amount ?? 3) * 100;
        window.scrollBy(0, step.direction === "up" ? -amount : amount);
        return { ok: true };
      }
      case "wait": {
        await new Promise((resolve) => window.setTimeout(resolve, step.ms));
        return { ok: true };
      }
      case "assert":
        return evaluateAssertion(step.assertion);
    }
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
  return { ok: false, reason: "unknown step" };
}

/**
 * Guest bootstrap: attach capture-phase listeners and post recorded steps to the
 * proxy (`window.parent`). Posts `recorder:ready` on install and keeps a quiet
 * heartbeat while active so the host can detect a strict-CSP guest that silently
 * blocked the shim without depending on one perfectly timed postMessage. Written
 * as a string factory referencing the two functions by name (they're serialized
 * alongside).
 */
function recorderBootstrap(
  secrets: SecretShapeRules,
  maxTextChars: number
): void {
  // These names are resolved from the serialized IIFE scope (see RECORDER_SHIM_JS).
  const toStep = eventToStep;
  const textOf = clickedText;
  // Values kept back as secrets in this recording; they never leave the iframe.
  const keptBack: string[] = [];
  const replayStep = runReplayStep;
  const debug = (message: string, details?: unknown) => {
    try {
      if (window.localStorage?.getItem("mcpjam:recorder-debug") === "1") {
        console.info("[recorder:guest] " + message, details ?? {});
      }
    } catch {
      /* debug logging is best-effort */
    }
  };
  const post = (data: unknown) => {
    try {
      window.parent.postMessage(data, "*");
    } catch {
      /* cross-origin post is best-effort */
    }
  };
  const handler = (event: Event) => {
    const step = toStep(event, secrets, keptBack);
    if (step) {
      debug("step", {
        type: event.type,
        tagName: (event.target as Element | null)?.tagName ?? null,
      });
      // The clicked element's text travels beside the step, not in it: the
      // step is what gets saved, and the text only seeds a check's field.
      const elementText =
        step.kind === "click"
          ? textOf(event.target as Element, maxTextChars, secrets, keptBack)
          : "";
      post(
        elementText
          ? { type: "recorder:step", step, elementText }
          : { type: "recorder:step", step }
      );
    }
  };
  const announceReady = () => {
    debug("ready");
    post({ type: "recorder:ready" });
  };

  // Host → guest replay: the host posts `recorder:replay-step` (one step at a
  // time, with a correlation `id`); the shim drives the live widget and posts
  // `recorder:replay-result` back. This is the inverse of the capture path and
  // the same channel the proxy already relays both ways.
  const onReplayMessage = (event: MessageEvent) => {
    const data = event.data as {
      type?: string;
      id?: unknown;
      step?: unknown;
    } | null;
    if (!data || data.type !== "recorder:replay-step") return;
    const id = data.id;
    debug("replay-step", { id });
    Promise.resolve(replayStep(data.step as never))
      .then((result) => {
        post({ type: "recorder:replay-result", id, ...result });
      })
      .catch((err: unknown) => {
        post({
          type: "recorder:replay-result",
          id,
          ok: false,
          reason: err instanceof Error ? err.message : String(err),
        });
      });
  };
  window.addEventListener("message", onReplayMessage);

  debug("bootstrap");
  document.addEventListener("click", handler, true);
  document.addEventListener("change", handler, true);

  // `srcdoc` navigations can replace the inner iframe while the first ready ping
  // is in flight. Ready is idempotent on the host, so repeat it across the short
  // boot window instead of treating one dropped postMessage as recorder failure.
  announceReady();
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", announceReady, {
      once: true,
    });
  }
  window.addEventListener("load", announceReady, { once: true });
  [50, 250, 1000, 2500].forEach((delay) => {
    window.setTimeout(announceReady, delay);
  });
  const heartbeat = window.setInterval(announceReady, 2000);
  window.addEventListener("pagehide", () => window.clearInterval(heartbeat), {
    once: true,
  });
}

/**
 * The shim source injected into the guest `srcdoc` (an IIFE). Serializes the
 * capture (`generateLocator`/`eventToStep`) AND replay
 * (`resolveLocator`/`runReplayStep`) functions so the injected code is exactly
 * what the tests exercise. Order matters: callees before `recorderBootstrap`,
 * which references them by name from the shared IIFE scope.
 */
export const RECORDER_SHIM_JS: string = [
  "(function(){",
  // esbuild/tsx may emit calls to its `__name` helper inside
  // Function.toString() output. The helper exists in the server module scope,
  // but not in the browser guest iframe where this IIFE runs.
  "var __name = function(target) { return target; };",
  holdsWithheld.toString(),
  generateLocator.toString(),
  readsAsSecretField.toString(),
  eventToStep.toString(),
  clickedText.toString(),
  resolveLocator.toString(),
  runReplayStep.toString(),
  recorderBootstrap.toString(),
  // The scrubber's rules and the text cap travel as data: the guest can't
  // import them.
  `recorderBootstrap(${JSON.stringify(SECRET_SHAPE_RULES)}, ${MAX_SCRIPTED_STEP_TEXT_CHARS});`,
  "})();",
].join("\n");
