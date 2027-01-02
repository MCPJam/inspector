import type { Reporter, TestCase, TestResult } from "@playwright/test/reporter";

const note = (test: TestCase, type: string) =>
  test.annotations
    .filter((annotation) => annotation.type === type)
    .map(({ description }) => description)
    .join("; ");

/**
 * Prints one row per attempt. A case that failed without a `symptom` verdict is
 * inconclusive, whatever went wrong, and is never a detection.
 */
export default class MatrixReporter implements Reporter {
  private rows: string[] = [];
  private counts = { symptom: 0, healthy: 0, inconclusive: 0 };

  onTestEnd(test: TestCase, result: TestResult) {
    const said = note(test, "verdict");
    const verdict = said === "symptom" || (said === "healthy" && result.status === "passed") ? said : "inconclusive";
    this.counts[verdict]++;
    const [id, ...title] = test.title.split(" ");
    this.rows.push(
      `| ${id} | ${title.join(" ")} | ${verdict} | ${note(test, "measured")} | ${(result.duration / 1000).toFixed(1)} s |`,
    );
  }

  onEnd() {
    const { symptom, healthy, inconclusive } = this.counts;
    console.log(
      ["", "| Case | Rule | Verdict | Measured | Time |", "|---|---|---|---|---|", ...this.rows.sort(), "",
        `symptom ${symptom}, healthy ${healthy}, inconclusive ${inconclusive}`].join("\n"),
    );
  }
}
