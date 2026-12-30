import { useState } from "react";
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

  it("rejects text the number field cannot parse instead of clearing the override", async () => {
    // For "3e" or "-" the browser reports the value as "", like a cleared
    // field; only `validity.badInput` says it is malformed.
    const { input, onSave } = setup(45);
    Object.defineProperty(input, "validity", {
      configurable: true,
      value: { badInput: true },
    });
    commit(input, "");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Enter a whole number from 1 to 300 seconds.",
    );
    expect(onSave).not.toHaveBeenCalled();
  });

  it("does not report a save in flight as invalid", async () => {
    // Pressing Back blurs the field and starts this save; reporting it would
    // disable Back before the click lands.
    let finish: () => void = () => {};
    const onSave = vi.fn(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    const { input, onInvalidChange } = setup(undefined, onSave);
    commit(input, "90");
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(90));
    expect(screen.getByText("Saving...")).toBeInTheDocument();
    expect(onInvalidChange).not.toHaveBeenCalledWith(true);
    finish();
  });

  it("drops its error when a newer saved value replaces the field", async () => {
    const { input, rerender, onSave, onInvalidChange } = setup(45);
    commit(input, "0");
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
  const less = () => screen.getByRole("button", { name: "Less time" });
  const more = () => screen.getByRole("button", { name: "More time" });
  const settle = () => act(async () => {});

  /** An `onSave` whose saves each stay in flight until `finish` or `fail`. */
  function heldSaves() {
    const held: { resolve: () => void; reject: (error: Error) => void }[] = [];
    return {
      onSave: vi.fn(
        (_value: number | null) =>
          new Promise<void>((resolve, reject) => {
            held.push({ resolve, reject });
          }),
      ),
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
