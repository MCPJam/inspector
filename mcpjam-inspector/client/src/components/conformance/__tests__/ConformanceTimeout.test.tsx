import { useState } from "react";
import { checkProperty } from "@mcpjam/testing/property";
import { deferred } from "@mcpjam/testing/unit";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConformanceTimeoutSetting } from "../ConformanceTimeout";

const toastError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/toast", () => ({
  toast: { error: toastError, success: vi.fn(), info: vi.fn() },
}));

const LABEL = "Total run timeout (seconds)";

function setup(
  seconds?: number,
  onSave = vi.fn(async (_value: number | null) => {}),
  onInvalidChange = vi.fn(),
) {
  const view = render(
    <ConformanceTimeoutSetting
      seconds={seconds}
      onSave={onSave}
      onInvalidChange={onInvalidChange}
    />,
  );
  return {
    ...view,
    onSave,
    onInvalidChange,
    input: screen.getByLabelText(LABEL),
  };
}

function commit(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}

/**
 * Types text like "3e" or "-", or takes it out again. The browser reads it as
 * "", like a cleared field; only `validity.badInput` says it is malformed.
 */
function typeMalformed(input: HTMLElement, badInput = true) {
  Object.defineProperty(input, "validity", {
    configurable: true,
    value: { badInput },
  });
  fireEvent.input(input, { target: { value: "" } });
}

const less = () => screen.getByRole("button", { name: "Less time" });
const more = () => screen.getByRole("button", { name: "More time" });

describe("ConformanceTimeoutSetting", () => {
  it("shows the 300-second default, with no Save button", () => {
    const { input } = setup();
    expect(input).toHaveValue(300);
    expect(
      screen.getByText(
        "Maximum time for the whole run. Defaults to 300 seconds (5 minutes).",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /save/i })).toBeNull();
  });

  it("shows a saved override", () => {
    const { input } = setup(45);
    expect(input).toHaveValue(45);
  });

  it.each([1, 90, 300])("saves %s seconds when the field is left", async (seconds) => {
    const { input, onSave } = setup(45);
    commit(input, String(seconds));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(seconds));
  });

  it("saves on Enter", async () => {
    const { input, onSave } = setup();
    fireEvent.change(input, { target: { value: "90" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(90));
  });

  it("does not save a value that did not change", async () => {
    const { input, onSave } = setup();
    commit(input, "300");
    await Promise.resolve();
    expect(onSave).not.toHaveBeenCalled();
  });

  it.each(["0", "301", "1.5", "-1"])(
    "rejects %s and reports it invalid until it is fixed",
    async (value) => {
      const { input, onSave, onInvalidChange } = setup();
      commit(input, value);
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Enter a whole number from 1 to 300 seconds.",
      );
      expect(onSave).not.toHaveBeenCalled();
      expect(onInvalidChange).toHaveBeenLastCalledWith(true);
      commit(input, "60");
      await waitFor(() =>
        expect(onInvalidChange).toHaveBeenLastCalledWith(false),
      );
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it.each(["45", ""])(
    'rejects malformed text typed over "%s" instead of clearing the override',
    async (before) => {
      const { input, onSave } = setup(45);
      fireEvent.input(input, { target: { value: before } });
      typeMalformed(input);
      expect(less()).toBeDisabled();
      expect(more()).toBeDisabled();
      fireEvent.blur(input);
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Enter a whole number from 1 to 300 seconds.",
      );
      expect(onSave).not.toHaveBeenCalled();
    },
  );

  it("drops its error when the malformed text is taken out", async () => {
    const { input, onSave, onInvalidChange } = setup(45);
    typeMalformed(input);
    fireEvent.blur(input);
    await screen.findByRole("alert");
    typeMalformed(input, false);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onInvalidChange).toHaveBeenLastCalledWith(false);
    fireEvent.blur(input);
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(null));
  });

  it("does not report a save in flight as invalid", async () => {
    // Pressing Back blurs the field and starts this save; reporting it would
    // disable Back before the click lands.
    const reply = deferred();
    const onSave = vi.fn(() => reply.promise);
    const { input, onInvalidChange } = setup(undefined, onSave);
    commit(input, "90");
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(90));
    expect(screen.getByText("Saving...")).toBeInTheDocument();
    expect(onInvalidChange).not.toHaveBeenCalledWith(true);
    reply.resolve();
  });

  it("drops its error when a newer saved value replaces the field", async () => {
    const { input, rerender, onSave, onInvalidChange } = setup(45);
    typeMalformed(input);
    fireEvent.blur(input);
    await screen.findByRole("alert");
    // A teammate saves 120.
    rerender(
      <ConformanceTimeoutSetting
        seconds={120}
        onSave={onSave}
        onInvalidChange={onInvalidChange}
      />,
    );
    expect(input).toHaveValue(120);
    expect(more()).toBeEnabled();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onInvalidChange).toHaveBeenLastCalledWith(false);
  });

  it("clears a saved override back to the default", async () => {
    function Saved() {
      const [seconds, setSeconds] = useState<number | undefined>(30);
      return (
        <ConformanceTimeoutSetting
          seconds={seconds}
          onSave={async (value) => setSeconds(value ?? undefined)}
        />
      );
    }
    render(<Saved />);
    const input = screen.getByLabelText(LABEL);
    expect(input).toHaveValue(30);
    commit(input, "");
    await waitFor(() => expect(input).toHaveValue(300));
  });

  it("compares a change with its own last save before the prop catches up", async () => {
    // A saved run's Settings reads a snapshot that may not move after a save.
    const { input, onSave } = setup();
    commit(input, "90");
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(90));
    commit(input, "300");
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith(300));
  });

  it("reports a failed save with a toast and keeps what was typed", async () => {
    toastError.mockClear();
    const onSave = vi.fn(async (_value: number | null) => {
      throw new Error("offline");
    });
    const { input } = setup(30, onSave);
    commit(input, "90");
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "Could not save the run timeout. Try again.",
      ),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(input).toHaveValue(90);
  });
});

describe("ConformanceTimeoutSetting - and + buttons", () => {
  const settle = () => act(async () => {});

  /** An `onSave` whose saves each stay in flight until `finish` or `fail`. */
  function heldSaves() {
    const held: ReturnType<typeof deferred>[] = [];
    return {
      onSave: vi.fn((_value: number | null) => {
        const reply = deferred();
        held.push(reply);
        return reply.promise;
      }),
      finish: () => act(async () => held.shift()!.resolve()),
      fail: () => act(async () => held.shift()!.reject(new Error("offline"))),
    };
  }

  it("moves one second per click and saves it", async () => {
    const { input, onSave } = setup(120);
    fireEvent.click(less());
    await settle();
    expect(input).toHaveValue(119);
    expect(onSave).toHaveBeenLastCalledWith(119);
    fireEvent.click(more());
    await settle();
    expect(input).toHaveValue(120);
    expect(onSave).toHaveBeenLastCalledWith(120);
  });

  it("stops at 1 and at 300", () => {
    const { input } = setup();
    expect(more()).toBeDisabled();
    expect(less()).toBeEnabled();
    fireEvent.change(input, { target: { value: "1" } });
    expect(less()).toBeDisabled();
    expect(more()).toBeEnabled();
  });

  it("counts from the default when the field is empty", async () => {
    const { input, onSave } = setup(45);
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(less());
    await settle();
    expect(input).toHaveValue(299);
    expect(onSave).toHaveBeenCalledWith(299);
  });

  it("turns both off while the field is invalid", () => {
    const { input } = setup();
    commit(input, "0");
    expect(less()).toBeDisabled();
    expect(more()).toBeDisabled();
  });

  it("saves the clicks made during a save once, after it", async () => {
    const { onSave, finish } = heldSaves();
    const { input } = setup(120, onSave);
    fireEvent.click(less());
    fireEvent.click(less());
    fireEvent.click(less());
    expect(onSave.mock.calls).toEqual([[119]]);
    await finish();
    // The save of 119 landing does not take the field back to it.
    expect(input).toHaveValue(117);
    expect(onSave.mock.calls).toEqual([[119], [117]]);
    await finish();
    expect(input).toHaveValue(117);
    expect(onSave).toHaveBeenCalledTimes(2);
  });

  it("saves the first value again when the clicks end back on it", async () => {
    // 119 is already on its way, so stopping at 120 still has to be saved.
    const { onSave, finish } = heldSaves();
    setup(120, onSave);
    fireEvent.click(less());
    fireEvent.click(more());
    await finish();
    expect(onSave.mock.calls).toEqual([[119], [120]]);
  });

  it("saves a waiting click when the save before it fails", async () => {
    toastError.mockClear();
    const { onSave, finish, fail } = heldSaves();
    const { input } = setup(120, onSave);
    fireEvent.click(less());
    fireEvent.click(less());
    await fail();
    expect(toastError).toHaveBeenCalledTimes(1);
    await finish();
    expect(onSave.mock.calls).toEqual([[119], [118]]);
    expect(input).toHaveValue(118);
  });

  it("keeps a waiting click whose save fails right after the one before it", async () => {
    toastError.mockClear();
    const first = deferred();
    const onSave = vi.fn((value: number | null) =>
      value === 119 ? first.promise : Promise.reject(new Error("offline")),
    );
    const { input } = setup(120, onSave);
    fireEvent.click(less());
    fireEvent.click(less());
    await act(async () => first.resolve());
    expect(onSave.mock.calls).toEqual([[119], [118]]);
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(input).toHaveValue(118);
  });

  it("saves a waiting click after Settings closes", async () => {
    const { onSave, finish } = heldSaves();
    const { unmount } = setup(120, onSave);
    fireEvent.click(less());
    fireEvent.click(less());
    unmount();
    await finish();
    expect(onSave.mock.calls).toEqual([[119], [118]]);
  });

  it("shows a teammate's save after the clicks are saved", async () => {
    const { input, onSave, rerender } = setup(120);
    fireEvent.click(less());
    await settle();
    rerender(<ConformanceTimeoutSetting seconds={60} onSave={onSave} />);
    expect(input).toHaveValue(60);
  });
});

describe("ConformanceTimeoutSetting, in any order of edits and replies", () => {
  const CLICKS = ["less", "more", "reply"] as const;
  const STEPS = [...CLICKS, ...CLICKS, "type", "teammate"] as const;
  /** Every reply that is due arrives before React renders again. */
  const settle = (start: () => void) =>
    act(async () => {
      start();
      await new Promise((resolve) => setTimeout(resolve));
    });

  it("keeps the last value asked for, and saves it unless a toast says it failed", async () => {
    const report = await checkProperty(
      async (draw) => {
        toastError.mockClear();
        let stored = draw.pick([120, undefined, 1, 300]);
        // A saved run's Settings reads a copy that no save moves.
        const live = draw.pick([true, false]);
        let show: (seconds?: number) => void = () => {};
        const held: ReturnType<typeof deferred>[] = [];
        let flying = 0;
        let landed = false;
        let failed = false;
        let failures = 0;
        let broke: string | undefined;

        async function onSave(value: number | null) {
          if (++flying > 1) broke = "saves go out one at a time";
          if (Number(value ?? 300) < 1 || Number(value ?? 300) > 300)
            broke = "an invalid value is never saved";
          const lands = draw.pick([true, false]);
          // Mostly later, which leaves time for clicks during the save.
          const atOnce = draw.choice(3) >= (landed ? 2 : 3);
          draw.note(
            `save ${value} ${lands ? "lands" : "fails"}${atOnce ? " at once" : ""}`,
          );
          if (!atOnce) {
            const reply = deferred();
            held.push(reply);
            await reply.promise;
          }
          flying--;
          failed = !lands;
          if (failed) {
            failures++;
            if (landed && atOnce) draw.saw("failed right after one landed");
            throw new Error("offline");
          }
          landed = true;
          stored = value ?? undefined;
          if (live) show(stored);
        }
        function Settings() {
          const [seconds, setSeconds] = useState(stored);
          show = setSeconds;
          return (
            <ConformanceTimeoutSetting seconds={seconds} onSave={onSave} />
          );
        }

        const { unmount } = render(<Settings />);
        const input = screen.getByLabelText<HTMLInputElement>(LABEL);
        const buttons = { less: less(), more: more() };
        let shown = String(stored ?? 300);
        const check = () => {
          const seconds = Number(shown);
          const valid = seconds >= 1 && seconds <= 300;
          if (broke) return broke;
          if (input.value !== shown) return `the field shows ${shown}`;
          if (buttons.less.matches(":enabled") !== (valid && seconds > 1))
            return "Less time works on a valid value above 1";
          if (buttons.more.matches(":enabled") !== (valid && seconds < 300))
            return "More time works on a valid value below 300";
          if (Boolean(screen.queryByText(/^Enter a whole/)) === valid)
            return "only an invalid value has an error";
          if (toastError.mock.calls.length !== failures)
            return "a failed save has one toast";
          const settled = valid && !flying && !failed;
          if (settled && seconds !== (stored ?? 300))
            return "a value with no save on its way and no failure is saved";
        };

        try {
          for (const step of draw.many(8, () => draw.pick(STEPS))) {
            landed = false;
            if (step === "less" || step === "more") {
              if (buttons[step].matches(":disabled")) continue;
              if (flying) draw.saw("clicked during a save");
              shown = String(Number(shown) + (step === "less" ? -1 : 1));
              draw.note(`${step}: ${shown}`);
              await settle(() => fireEvent.click(buttons[step]));
            } else if (step === "type") {
              // The field is read-only during a save.
              if (flying) continue;
              const text = draw.pick(["90", "", "0", "301"]);
              draw.note(`type "${text}"`);
              failed = false;
              shown = text || "300";
              if (["0", "301"].includes(text))
                draw.saw("typed an invalid value");
              await settle(() => commit(input, text));
            } else if (step === "teammate") {
              if (!live) continue;
              const seconds = draw.pick([60, 120, undefined]);
              if (seconds === stored) continue;
              draw.note(`a teammate saves ${seconds}`);
              stored = seconds;
              if (flying) draw.saw("kept over a teammate's");
              else {
                draw.saw("took a teammate's");
                shown = String(seconds ?? 300);
                failed = false;
              }
              await settle(() => show(seconds));
            } else if (held.length) {
              draw.note("the reply arrives");
              await settle(() => held.shift()!.resolve());
            }
            const rule = check();
            if (rule) return rule;
          }
          while (held.length) await settle(() => held.shift()!.resolve());
          return check();
        } finally {
          unmount();
        }
      },
      { runs: 120, seed: 9868 },
    );
    for (const label of [
      "clicked during a save",
      "failed right after one landed",
      "typed an invalid value",
      "took a teammate's",
      "kept over a teammate's",
    ])
      expect(report.saw[label], label).toBeGreaterThanOrEqual(5);
  });
});
