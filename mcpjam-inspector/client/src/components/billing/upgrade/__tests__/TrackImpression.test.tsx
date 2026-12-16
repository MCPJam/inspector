import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { TrackImpression } from "../TrackImpression";

describe("TrackImpression", () => {
  it("fires onHide once on pagehide, not again on unmount", () => {
    const onShow = vi.fn();
    const onHide = vi.fn();
    const view = render(<TrackImpression onShow={onShow} onHide={onHide} />);
    expect(onShow).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new Event("pagehide"));
    view.unmount();

    expect(onHide).toHaveBeenCalledTimes(1);
  });

  it("fires onHide on unmount", () => {
    const onHide = vi.fn();
    const view = render(<TrackImpression onShow={vi.fn()} onHide={onHide} />);
    view.unmount();
    expect(onHide).toHaveBeenCalledTimes(1);
  });
});
