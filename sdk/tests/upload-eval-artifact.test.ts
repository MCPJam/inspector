const sentryMocks = vi.hoisted(() => ({
  captureEvalReportingFailure: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../src/sentry", () => ({
  captureEvalReportingFailure: sentryMocks.captureEvalReportingFailure,
}));

import { uploadEvalArtifact } from "../src/upload-eval-artifact";
import { EvalReportingError } from "../src/errors";

function errorResponse(status: number, message: string): any {
  return {
    ok: false,
    status,
    statusText: "Error",
    json: async () => ({ ok: false, error: message }),
  };
}

describe("uploadEvalArtifact", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    sentryMocks.captureEvalReportingFailure.mockClear();
    vi.restoreAllMocks();
  });

  it("captures once when artifact parsing fails", async () => {
    await expect(
      uploadEvalArtifact({
        apiKey: "sk_test_key",
        artifact: "{}",
        format: "custom",
        suiteName: "parse-failure",
      })
    ).rejects.toThrow("customParser is required when format is 'custom'");

    expect(sentryMocks.captureEvalReportingFailure).toHaveBeenCalledTimes(1);
    expect(sentryMocks.captureEvalReportingFailure).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        apiKey: "sk_test_key",
        artifactFormat: "custom",
        entrypoint: "uploadEvalArtifact",
        suiteName: "parse-failure",
      })
    );
  });

  it("captures once when reporting parsed artifact results fails", async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(errorResponse(404, "Not Found")) as any;

    await expect(
      uploadEvalArtifact({
        apiKey: "sk_test_key",
        artifact: {},
        customParser: () => [{ caseTitle: "case-1", passed: true }],
        format: "custom",
        suiteName: "report-failure",
      })
    ).rejects.toBeInstanceOf(EvalReportingError);

    expect(sentryMocks.captureEvalReportingFailure).toHaveBeenCalledTimes(1);
    expect(sentryMocks.captureEvalReportingFailure).toHaveBeenCalledWith(
      expect.any(EvalReportingError),
      expect.objectContaining({
        apiKey: "sk_test_key",
        artifactFormat: "custom",
        entrypoint: "uploadEvalArtifact",
        suiteName: "report-failure",
      })
    );
  });

  it("awaits a customParser that returns a promise before reporting", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(errorResponse(404, "Not Found"));
    global.fetch = fetchMock as any;

    await expect(
      uploadEvalArtifact({
        apiKey: "sk_test_key",
        artifact: {},
        customParser: async () => [{ caseTitle: "case-1", passed: true }],
        format: "custom",
        suiteName: "async-parser",
      })
    ).rejects.toBeInstanceOf(EvalReportingError);
    // Reporting only starts once the parsed results exist.
    expect(fetchMock).toHaveBeenCalled();
  });

  it("passes the reporting options it doesn't read itself on to the reporter", async () => {
    const fetchSpy = vi
      .spyOn(global, "fetch")
      .mockResolvedValue(errorResponse(404, "Not Found"));

    await expect(
      uploadEvalArtifact({
        apiKey: "sk_test_key",
        artifact: {},
        customParser: () => [{ caseTitle: "case-1", passed: true }],
        format: "custom",
        project: "proj_forwarded",
        suiteName: "forwarded-options",
      })
    ).rejects.toBeInstanceOf(EvalReportingError);
    // A dropped `project` files the run to the default project instead.
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain(
      "/projects/proj_forwarded/"
    );
  });

  it("captures once when an async customParser rejects", async () => {
    await expect(
      uploadEvalArtifact({
        apiKey: "sk_test_key",
        artifact: {},
        customParser: async () => {
          throw new Error("bad artifact");
        },
        format: "custom",
        suiteName: "async-parse-failure",
      })
    ).rejects.toThrow("bad artifact");
    expect(sentryMocks.captureEvalReportingFailure).toHaveBeenCalledTimes(1);
  });
});
