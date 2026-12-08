import { lazy } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { reportBoundaryError } = vi.hoisted(() => ({
  reportBoundaryError: vi.fn(),
}));
vi.mock("@/lib/error-reporting", () => ({
  reportBoundaryError,
  reportCaught: vi.fn(),
}));

import { TraceTimelineBoundary } from "../trace-timeline-boundary";
import { MODULE_LOAD_ERROR_COPY } from "@/lib/module-load-error";

const STALE_CHUNK_MESSAGES = [
  "Failed to fetch dynamically imported module: https://app.mcpjam.com/assets/trace-timeline-old.js",
  "'text/html' is not a valid JavaScript MIME type for module script 'https://app.mcpjam.com/assets/trace-timeline-old.js'.",
];

function Boom(): never {
  throw new Error("timeline render failed");
}

describe("TraceTimelineBoundary", () => {
  let consoleError: ReturnType<typeof vi.spyOn>;
  const reload = vi.fn();
  const originalLocation = window.location;

  beforeEach(() => {
    reportBoundaryError.mockReset();
    reload.mockReset();
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, reload },
    });
  });

  afterEach(() => {
    consoleError.mockRestore();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: originalLocation,
    });
  });

  it.each(STALE_CHUNK_MESSAGES)(
    "keeps a stale chunk failure in the panel and offers a reload: %s",
    async (message) => {
      const StaleTimeline = lazy(() => Promise.reject(new TypeError(message)));
      render(
        <div>
          <p>Trace header</p>
          <TraceTimelineBoundary>
            <StaleTimeline />
          </TraceTimelineBoundary>
        </div>,
      );

      expect(
        await screen.findByText(MODULE_LOAD_ERROR_COPY.title),
      ).toBeInTheDocument();
      expect(screen.getByText("Trace header")).toBeInTheDocument();
      expect(reportBoundaryError).toHaveBeenCalledWith(
        expect.objectContaining({ message }),
        expect.anything(),
        "trace_timeline",
      );

      await userEvent.click(
        screen.getByRole("button", { name: MODULE_LOAD_ERROR_COPY.actionLabel }),
      );
      expect(reload).toHaveBeenCalledTimes(1);
    },
  );

  it("shows an error card with retry for other timeline failures", async () => {
    render(
      <TraceTimelineBoundary>
        <Boom />
      </TraceTimelineBoundary>,
    );

    expect(
      screen.queryByText(MODULE_LOAD_ERROR_COPY.title),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /retry/i }),
    ).toBeInTheDocument();
    expect(reportBoundaryError).toHaveBeenCalledTimes(1);
  });
});
