/** @vitest-environment jsdom */
/// <reference lib="dom" />
import { describe, expect, it, vi } from "vitest";
import { SECRET_SHAPE_RULES } from "@/shared/log-scrubber";
import { MAX_SCRIPTED_STEP_TEXT_CHARS } from "@/shared/scripted-steps";
import {
  RECORDER_SHIM_JS,
  clickedText,
  eventToStep,
  generateLocator,
  resolveLocator,
  runReplayStep,
} from "../recorder-shim";

function mount(html: string): HTMLElement {
  document.body.innerHTML = html;
  return document.body;
}

/** The change event the browser fires when a person leaves a field they typed in. */
function typeInto(html: string, value: string): Event {
  mount(html);
  const field = document.querySelector<HTMLInputElement>("input, textarea")!;
  field.value = value;
  let fired: Event | undefined;
  field.addEventListener("change", (event) => (fired = event), { once: true });
  field.dispatchEvent(new Event("change", { bubbles: true }));
  return fired!;
}

describe("generateLocator", () => {
  it("prefers data-testid", () => {
    mount(`<button data-testid="save" role="button">Save</button>`);
    const el = document.querySelector("button")!;
    expect(generateLocator(el)).toEqual({ testId: "save" });
  });

  it("adds nth when a testId is non-unique, and the locator resolves back", () => {
    mount(
      `<div data-testid="row"></div><div data-testid="row" id="second"></div>`
    );
    const second = document.getElementById("second")!;
    const loc = generateLocator(second);
    expect(loc.testId).toBe("row");
    expect(loc.nth).toBe(1);
    // resolve-back: the locator uniquely identifies the element.
    const matches = document.querySelectorAll(`[data-testid="row"]`);
    expect(matches[loc.nth!]).toBe(second);
  });

  it("falls back to ARIA role + accessible name", () => {
    mount(`<button>Submit</button>`);
    const el = document.querySelector("button")!;
    expect(generateLocator(el)).toEqual({
      role: { role: "button", name: "Submit" },
    });
  });

  it("uses an explicit role and aria-label over text", () => {
    mount(`<div role="link" aria-label="Home">x</div>`);
    const el = document.querySelector("div")!;
    expect(generateLocator(el)).toEqual({
      role: { role: "link", name: "Home" },
    });
  });

  it("treats <a href> as a link role", () => {
    mount(`<a href="/x">Docs</a>`);
    const el = document.querySelector("a")!;
    expect(generateLocator(el)).toEqual({
      role: { role: "link", name: "Docs" },
    });
  });

  it("falls back to visible text for a non-role element", () => {
    mount(`<span>Hello world</span>`);
    const el = document.querySelector("span")!;
    expect(generateLocator(el)).toEqual({ text: "Hello world" });
  });

  it("falls back to a CSS path that resolves back to the element", () => {
    mount(`<section><i></i><i></i><i id="t"></i></section>`);
    const el = document.getElementById("t")!;
    const loc = generateLocator(el);
    expect(loc.css).toBeTruthy();
    // CSS resolves uniquely (id short-circuit) → no nth needed.
    expect(document.querySelector(loc.css!)).toBe(el);
  });

  // Generate-and-verify: every emitted locator must re-select the EXACT element
  // it was generated from. Ambiguous role/text candidates are rejected in favor
  // of the unique CSS path — no element-type heuristics. (Draft.)
  it("rejects a duplicate-named role candidate and emits a locator that round-trips", () => {
    mount(`<button>Save</button><button>Save</button>`);
    const second = document.querySelectorAll("button")[1]!;
    const loc = generateLocator(second);
    // role+name="Save" is ambiguous (resolves to the FIRST button), so it must
    // not be emitted bare; whatever we emit re-selects the SECOND button.
    expect(resolveLocator(loc)).toBe(second);
    expect(resolveLocator({ role: { role: "button", name: "Save" } })).not.toBe(
      second
    );
  });

  it("rejects an ambiguous text candidate and emits a locator that round-trips", () => {
    mount(`<div><span>Go</span></div><div><span id="t">Go</span></div>`);
    const second = document.getElementById("t")!;
    const loc = generateLocator(second);
    expect(resolveLocator(loc)).toBe(second);
    // Proves the bare text locator alone would mis-resolve.
    expect(resolveLocator({ text: "Go" })).not.toBe(second);
  });

  it("emits text when it uniquely identifies the element (round-trips)", () => {
    mount(`<span>Hello world</span>`);
    const el = document.querySelector("span")!;
    const loc = generateLocator(el);
    expect(loc).toEqual({ text: "Hello world" });
    expect(resolveLocator(loc)).toBe(el);
  });
});

describe("secrets never leave the app through a step", () => {
  it("keeps back typing in a field whose label names a secret, and not one labelled City", () => {
    const keyed = eventToStep(
      typeInto(`<label for="f1">API key</label><input id="f1" />`, "plain-value-123"),
      SECRET_SHAPE_RULES
    );
    expect(keyed).toMatchObject({ kind: "type", text: "{{secret:?}}" });
    const wrapped = eventToStep(
      typeInto(`<label>Access token <input /></label>`, "plain-value-123"),
      SECRET_SHAPE_RULES
    );
    expect(wrapped).toMatchObject({ text: "{{secret:?}}" });
    const labelledBy = eventToStep(
      typeInto(`<span id="l1">Password</span><input aria-labelledby="l1" />`, "plain-value-123"),
      SECRET_SHAPE_RULES
    );
    expect(labelledBy).toMatchObject({ text: "{{secret:?}}" });
    const city = eventToStep(
      typeInto(`<label for="c1">City</label><input id="c1" />`, "Lima"),
      SECRET_SHAPE_RULES
    );
    expect(city).toMatchObject({ kind: "type", text: "Lima" });
  });

  it("does not locate a field pre-filled with a key by that key", () => {
    const token = "ghp_" + "A".repeat(36);
    const step = eventToStep(
      typeInto(`<textarea name="notes">${token}</textarea>`, "edited"),
      SECRET_SHAPE_RULES
    );
    expect(JSON.stringify(step)).not.toContain(token);
    mount(`<div><textarea name="notes">${token}</textarea></div>`);
    const click = new MouseEvent("click", { bubbles: true });
    let fired: Event | undefined;
    document.querySelector("textarea")!.addEventListener("click", (e) => (fired = e), { once: true });
    document.querySelector("textarea")!.dispatchEvent(click);
    expect(JSON.stringify(eventToStep(fired!, SECRET_SHAPE_RULES))).not.toContain(token);
  });

  it("does not locate a button by a value the recording already kept back", () => {
    const posted: unknown[] = [];
    const postSpy = vi
      .spyOn(window.parent, "postMessage")
      .mockImplementation((data) => {
        posted.push(data);
      });
    vi.useFakeTimers();
    try {
      mount(
        `<label for="pin">PIN</label><input id="pin" type="password" />` +
          `<button id="hold">Hold seat for 73914</button>`
      );
      new Function(RECORDER_SHIM_JS)();
      const field = document.querySelector("input")!;
      field.value = "73914";
      field.dispatchEvent(new Event("change", { bubbles: true }));
      document
        .getElementById("hold")!
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(posted).toContainEqual({
        type: "recorder:step",
        step: { kind: "type", target: expect.anything(), text: "{{secret:?}}" },
      });
      expect(posted).toContainEqual({
        type: "recorder:step",
        step: { kind: "click", target: { css: "#hold" } },
      });
      expect(JSON.stringify(posted)).not.toContain("73914");
    } finally {
      postSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  /** Types `value` into a password field, clicks `target`, and returns what the shim posted. */
  function recordEcho(value: string, targetHtml: string, target = "#target"): unknown[] {
    const posted: unknown[] = [];
    const postSpy = vi
      .spyOn(window.parent, "postMessage")
      .mockImplementation((data) => {
        posted.push(data);
      });
    vi.useFakeTimers();
    try {
      mount(`<label for="pin">PIN</label><input id="pin" type="password" />${targetHtml}`);
      new Function(RECORDER_SHIM_JS)();
      const field = document.querySelector("input")!;
      field.value = value;
      field.dispatchEvent(new Event("change", { bubbles: true }));
      document
        .querySelector(target)!
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      return posted;
    } finally {
      postSpy.mockRestore();
      vi.useRealTimers();
    }
  }
  const clickTarget = (posted: unknown[]) =>
    (posted as Array<{ step?: { kind: string; target: unknown } }>)
      .find((data) => data.step?.kind === "click")?.step?.target;

  it("keeps a withheld value back when it is typed again into an ordinary field", () => {
    const keptBack: string[] = [];
    const steps = [
      eventToStep(typeInto(`<input id="pin" type="password" />`, "plain-value-123"), SECRET_SHAPE_RULES, keptBack),
      eventToStep(typeInto(`<textarea id="notes"></textarea>`, "plain-value-123"), SECRET_SHAPE_RULES, keptBack),
      eventToStep(typeInto(`<input id="city" />`, "Lima"), SECRET_SHAPE_RULES, keptBack),
    ];
    expect(steps.map((step) => step && "text" in step ? step.text : null)).toEqual([
      "{{secret:?}}",
      "{{secret:?}}",
      "Lima",
    ]);
    expect(JSON.stringify(steps)).not.toContain("plain-value-123");
  });

  it("keeps a short withheld value out of a locator when it stands as a whole word", () => {
    const posted = recordEcho("739", `<button id="target">Confirm 739</button>`);
    expect(clickTarget(posted)).toEqual({ css: "#target" });
    expect(JSON.stringify(posted)).not.toContain("739");
  });

  it("still locates by text that only contains a short withheld value inside a longer word", () => {
    const posted = recordEcho("739", `<button id="target">Gate 7390</button>`);
    expect(clickTarget(posted)).toEqual({ role: { role: "button", name: "Gate 7390" } });
  });

  it("compares a withheld value's spacing collapsed, as locator text is read", () => {
    const posted = recordEcho("blue  meadow", `<button id="target">Use blue meadow</button>`);
    expect(clickTarget(posted)).toEqual({ css: "#target" });
    expect(JSON.stringify(posted)).not.toMatch(/blue\s+meadow/);
  });

  it("does not locate by a test id that holds a withheld value", () => {
    const posted = recordEcho(
      "hunter2-correct-horse",
      `<button id="target" data-testid="confirm-hunter2-correct-horse">Confirm</button>`
    );
    expect(clickTarget(posted)).toEqual({ role: { role: "button", name: "Confirm" } });
    expect(JSON.stringify(posted)).not.toContain("hunter2-correct-horse");
  });

  it("does not locate by an id that holds a withheld value, and the structural path finds the element", () => {
    const posted = recordEcho(
      "73914",
      `<div><button>Hold</button><button id="hold-73914">Hold</button></div>`,
      "#hold-73914"
    );
    const target = clickTarget(posted) as Parameters<typeof resolveLocator>[0];
    expect(JSON.stringify(posted)).not.toContain("73914");
    expect(target).toHaveProperty("css");
    expect(resolveLocator(target)).toBe(document.getElementById("hold-73914"));
  });
});

describe("eventToStep", () => {
  it("maps a click to a click step", () => {
    mount(`<button data-testid="go">Go</button>`);
    const el = document.querySelector("button")!;
    const step = eventToStep({ type: "click", target: el } as unknown as Event);
    expect(step).toEqual({ kind: "click", target: { testId: "go" } });
  });

  it("maps an input change to a type step with the value", () => {
    mount(`<input data-testid="name" />`);
    const el = document.querySelector("input")! as HTMLInputElement;
    el.value = "Ada";
    const step = eventToStep({
      type: "change",
      target: el,
    } as unknown as Event);
    expect(step).toEqual({
      kind: "type",
      target: { testId: "name" },
      text: "Ada",
    });
  });

  it("types a placeholder, not the value, when the field or value reads as a secret", () => {
    for (const [html, value] of [
      [`<input type="password" data-testid="f" />`, "hunter2"],
      [`<input name="api_key" data-testid="f" />`, "abc"],
      [`<input aria-label="Access token" data-testid="f" />`, "abc"],
      [`<input autocomplete="current-password" data-testid="f" />`, "abc"],
      [`<input data-testid="f" />`, "sk-proj-abcdefghijklmnop1234"],
      [`<textarea data-testid="f"></textarea>`, "Authorization: Bearer abc.def"],
      [`<input type="email" name="email" data-testid="f" />`, "ada@example.com"],
    ]) {
      expect(eventToStep(typeInto(html, value), SECRET_SHAPE_RULES)).toEqual({
        kind: "type",
        target: { testId: "f" },
        text: "{{secret:?}}",
      });
    }
  });

  it("keeps ordinary typing and skips a checkbox's change", () => {
    expect(
      eventToStep(typeInto(`<input name="city" />`, "Lima"), SECRET_SHAPE_RULES)
    ).toMatchObject({ kind: "type", text: "Lima" });
    expect(
      eventToStep(typeInto(`<input name="email_domain" />`, "example.com"), SECRET_SHAPE_RULES)
    ).toMatchObject({ text: "example.com" });
    expect(
      eventToStep(typeInto(`<input type="checkbox" />`, "on"), SECRET_SHAPE_RULES)
    ).toBeNull();
  });

  it("ignores non-recordable events", () => {
    mount(`<div>x</div>`);
    const el = document.querySelector("div")!;
    expect(
      eventToStep({ type: "mouseover", target: el } as unknown as Event)
    ).toBeNull();
  });
});

describe("clickedText", () => {
  it("reads the element's text with whitespace collapsed", () => {
    mount(`<div id="fare">\n  <b>LA2045</b>\n  ·  <span>$412</span>\n</div>`);
    expect(clickedText(document.getElementById("fare")!, 100)).toBe(
      "LA2045 · $412"
    );
  });

  it("caps long text and is empty for an element with none", () => {
    mount(`<p>${"word ".repeat(10)}</p><input />`);
    expect(clickedText(document.querySelector("p")!, 9)).toBe("word word");
    expect(clickedText(document.querySelector("input")!, 100)).toBe("");
  });

  it("keeps the text of a field named as a secret in the app, clicked or inside what was clicked", () => {
    mount(
      `<textarea id="key" name="api_key">abcd</textarea>` +
        `<div id="form"><label>Access token <textarea>wxyz</textarea></label></div>` +
        `<textarea id="notes" name="notes">Window seat</textarea>`
    );
    const text = (id: string) =>
      clickedText(document.getElementById(id)!, 100, SECRET_SHAPE_RULES);
    expect(text("key")).toBe("");
    expect(text("form")).toBe("");
    expect(text("notes")).toBe("Window seat");
  });

  it("keeps out a value kept back as a secret, whatever its spacing", () => {
    mount(
      `<div id="card">Card <b>4111  1111</b>\n 1111</div>` +
        `<div id="pin">Confirm 739</div>` +
        `<div id="seats">7 seats</div>`
    );
    const keptBack = ["4111 1111\n1111", "739"];
    const text = (id: string) =>
      clickedText(document.getElementById(id)!, 100, SECRET_SHAPE_RULES, keptBack);
    expect(text("card")).toBe("");
    expect(text("pin")).toBe("");
    expect(text("seats")).toBe("7 seats");
  });
});

describe("resolveLocator (inverse of generateLocator)", () => {
  // The strongest guarantee: a locator recorded from an element resolves back to
  // that exact element. Covers every priority tier + nth.
  const roundTripCases: Array<{ name: string; html: string; pick: string }> = [
    {
      name: "testId",
      html: `<button data-testid="save">Save</button>`,
      pick: "button",
    },
    { name: "role+name", html: `<button>Submit</button>`, pick: "button" },
    {
      name: "explicit role + aria-label",
      html: `<div role="link" aria-label="Home">x</div>`,
      pick: "div",
    },
    { name: "anchor link", html: `<a href="/x">Docs</a>`, pick: "a" },
    { name: "visible text", html: `<span>Hello world</span>`, pick: "span" },
    {
      name: "css path",
      html: `<section><i></i><i></i><i id="t"></i></section>`,
      pick: "#t",
    },
  ];
  for (const { name, html, pick } of roundTripCases) {
    it(`round-trips via ${name}`, () => {
      mount(html);
      const el = document.querySelector(pick)!;
      const loc = generateLocator(el);
      expect(resolveLocator(loc)).toBe(el);
    });
  }

  it("honors nth for non-unique testId", () => {
    mount(
      `<div data-testid="row"></div><div data-testid="row" id="second"></div>`
    );
    const second = document.getElementById("second")!;
    const loc = generateLocator(second);
    expect(resolveLocator(loc)).toBe(second);
  });

  it("returns null when nothing matches", () => {
    mount(`<button data-testid="a">A</button>`);
    expect(resolveLocator({ testId: "missing" })).toBeNull();
  });

  it("resolves the smallest element for a text locator", () => {
    mount(`<div>wrap <button>Add to cart</button></div>`);
    const btn = document.querySelector("button")!;
    expect(resolveLocator({ text: "Add to cart" })).toBe(btn);
  });
});

describe("runReplayStep", () => {
  it("clicks the resolved element", async () => {
    mount(`<button data-testid="go">Go</button>`);
    const btn = document.querySelector("button")! as HTMLButtonElement;
    let clicked = 0;
    btn.addEventListener("click", () => (clicked += 1));
    const result = await runReplayStep({
      kind: "click",
      target: { testId: "go" },
    });
    expect(result.ok).toBe(true);
    expect(clicked).toBe(1);
  });

  it("fails a click when the element is absent", async () => {
    mount(`<div></div>`);
    const result = await runReplayStep({
      kind: "click",
      target: { testId: "nope" },
    });
    expect(result).toEqual({ ok: false, reason: "element not found" });
  });

  it("types into an input and fires input + change", async () => {
    mount(`<input data-testid="q" />`);
    const input = document.querySelector("input")! as HTMLInputElement;
    const events: string[] = [];
    input.addEventListener("input", () => events.push("input"));
    input.addEventListener("change", () => events.push("change"));
    const result = await runReplayStep({
      kind: "type",
      target: { testId: "q" },
      text: "coke",
    });
    expect(result.ok).toBe(true);
    expect(input.value).toBe("coke");
    expect(events).toEqual(["input", "change"]);
  });

  it("passes a textVisible assertion when present, fails when absent", async () => {
    mount(`<p>In stock</p>`);
    expect(
      await runReplayStep({
        kind: "assert",
        assertion: { type: "textVisible", text: "In stock" },
      })
    ).toEqual({ ok: true });
    expect(
      (
        await runReplayStep({
          kind: "assert",
          assertion: { type: "textVisible", text: "Sold out" },
        })
      ).ok
    ).toBe(false);
  });

  it("checks inputValue assertions", async () => {
    mount(`<input data-testid="q" value="coke" />`);
    expect(
      (
        await runReplayStep({
          kind: "assert",
          assertion: {
            type: "inputValue",
            target: { testId: "q" },
            equals: "coke",
          },
        })
      ).ok
    ).toBe(true);
    expect(
      (
        await runReplayStep({
          kind: "assert",
          assertion: {
            type: "inputValue",
            target: { testId: "q" },
            equals: "pepsi",
          },
        })
      ).ok
    ).toBe(false);
  });

  it("defers widgetToolCalled to the host", async () => {
    mount(`<div></div>`);
    const result = await runReplayStep({
      kind: "assert",
      assertion: { type: "widgetToolCalled", toolName: "add-to-cart" },
    });
    expect(result).toEqual({ ok: true, deferred: "widgetToolCalled" });
  });
});

describe("RECORDER_SHIM_JS", () => {
  it("is a self-contained IIFE bundling the recorder functions", () => {
    expect(RECORDER_SHIM_JS).toContain("function generateLocator");
    expect(RECORDER_SHIM_JS).toContain("function eventToStep");
    expect(RECORDER_SHIM_JS).toContain("function resolveLocator");
    expect(RECORDER_SHIM_JS).toContain("runReplayStep");
    expect(RECORDER_SHIM_JS).toContain("recorder:replay-step");
    expect(RECORDER_SHIM_JS).toContain("recorderBootstrap({");
    expect(RECORDER_SHIM_JS).toContain(
      "var __name = function(target) { return target; };"
    );
    expect(RECORDER_SHIM_JS.startsWith("(function(){")).toBe(true);
  });

  it("keeps retrying recorder:ready so late arming does not lose attach", () => {
    vi.useFakeTimers();
    const posted: unknown[] = [];
    const postSpy = vi
      .spyOn(window.parent, "postMessage")
      .mockImplementation((data) => {
        posted.push(data);
      });

    try {
      new Function(RECORDER_SHIM_JS)();
      const readyCount = () =>
        posted.filter(
          (message) =>
            typeof message === "object" &&
            message != null &&
            (message as { type?: string }).type === "recorder:ready"
        ).length;

      expect(readyCount()).toBeGreaterThanOrEqual(1);
      vi.advanceTimersByTime(2500);
      expect(readyCount()).toBeGreaterThan(1);
      vi.advanceTimersByTime(6000);
      expect(readyCount()).toBeGreaterThan(4);
    } finally {
      postSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("posts a typed password as the placeholder only, so its value never leaves the app", () => {
    const posted: unknown[] = [];
    const postSpy = vi
      .spyOn(window.parent, "postMessage")
      .mockImplementation((data) => {
        posted.push(data);
      });
    vi.useFakeTimers();
    try {
      mount(`<label>Password <input type="password" data-testid="pw" /></label>`);
      new Function(RECORDER_SHIM_JS)();
      const field = document.querySelector("input")!;
      field.value = "hunter2-correct-horse";
      field.dispatchEvent(new Event("change", { bubbles: true }));
      expect(posted).toContainEqual({
        type: "recorder:step",
        step: { kind: "type", target: { testId: "pw" }, text: "{{secret:?}}" },
      });
      expect(JSON.stringify(posted)).not.toContain("hunter2");
    } finally {
      postSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("posts a clicked element's text beside the click step, capped at the check's limit", () => {
    const posted: unknown[] = [];
    const postSpy = vi
      .spyOn(window.parent, "postMessage")
      .mockImplementation((data) => {
        posted.push(data);
      });
    vi.useFakeTimers();
    try {
      mount(
        `<div data-testid="fare"><b>LA2045</b> · <span>$412</span></div>` +
          `<p data-testid="long">${"a".repeat(MAX_SCRIPTED_STEP_TEXT_CHARS + 10)}</p>` +
          `<button data-testid="icon"></button>`
      );
      new Function(RECORDER_SHIM_JS)();
      const click = (testId: string) =>
        document
          .querySelector(`[data-testid="${testId}"]`)!
          .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      click("fare");
      click("long");
      click("icon");
      expect(posted).toContainEqual({
        type: "recorder:step",
        step: { kind: "click", target: { testId: "fare" } },
        elementText: "LA2045 · $412",
      });
      expect(posted).toContainEqual({
        type: "recorder:step",
        step: { kind: "click", target: { testId: "long" } },
        elementText: "a".repeat(MAX_SCRIPTED_STEP_TEXT_CHARS),
      });
      expect(posted).toContainEqual({
        type: "recorder:step",
        step: { kind: "click", target: { testId: "icon" } },
      });
    } finally {
      postSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("keeps a clicked element's text in the app when it is shaped like a secret", () => {
    const posted: unknown[] = [];
    const postSpy = vi
      .spyOn(window.parent, "postMessage")
      .mockImplementation((data) => {
        posted.push(data);
      });
    vi.useFakeTimers();
    try {
      mount(`<p data-testid="key">Your key: sk-live-4eC39HqLyjWDarjtT1zdp7dc</p>`);
      new Function(RECORDER_SHIM_JS)();
      document
        .querySelector("p")!
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(posted).toContainEqual({
        type: "recorder:step",
        step: { kind: "click", target: { testId: "key" } },
      });
      expect(JSON.stringify(posted)).not.toContain("4eC39HqLyjWDarjtT1zdp7dc");
    } finally {
      postSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("posts no text for a click on a field named as a secret, only its locator", () => {
    const posted: unknown[] = [];
    const postSpy = vi
      .spyOn(window.parent, "postMessage")
      .mockImplementation((data) => {
        posted.push(data);
      });
    vi.useFakeTimers();
    try {
      mount(`<textarea name="api_key" data-testid="key">abcd</textarea>`);
      new Function(RECORDER_SHIM_JS)();
      document
        .querySelector("textarea")!
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(posted).toContainEqual({
        type: "recorder:step",
        step: { kind: "click", target: { testId: "key" } },
      });
      expect(JSON.stringify(posted)).not.toContain("abcd");
    } finally {
      postSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("does not depend on the bundler's ambient __name helper", () => {
    const posted: unknown[] = [];
    const postSpy = vi
      .spyOn(window.parent, "postMessage")
      .mockImplementation((data) => {
        posted.push(data);
      });

    try {
      const runWithoutAmbientBundlerHelpers = new Function(
        "window",
        "document",
        "CSS",
        "var __name; " + RECORDER_SHIM_JS
      );

      expect(() =>
        runWithoutAmbientBundlerHelpers(window, document, CSS)
      ).not.toThrow();
      expect(posted).toContainEqual({ type: "recorder:ready" });
    } finally {
      postSpy.mockRestore();
    }
  });
});
