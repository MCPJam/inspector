import type { EvalResultInput } from "../eval-reporting-types.js";

function parseAttributes(raw: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  const attrRegex = /([A-Za-z_:][\w:.-]*)=(["'])([\s\S]*?)\2/g;
  for (const match of raw.matchAll(attrRegex)) {
    const key = match[1];
    const value = match[3] ?? "";
    attributes[key] = value;
  }
  return attributes;
}

function sanitizeId(value: string): string {
  return value.replace(/[^a-zA-Z0-9_.:-]/g, "_");
}

export function parseJUnitXmlArtifact(xml: string): EvalResultInput[] {
  const results: EvalResultInput[] = [];
  // An opening tag's attributes run to the first `>` outside quotes: a quoted
  // value may hold one (`name="renders <Foo />"`). The self-closing form comes
  // first: tried second, the paired form would take the `/` of `<testcase .../>`
  // and run on to the next `</testcase>`, swallowing the case after it.
  const attrs = String.raw`(?:[^>"']|"[^"]*"|'[^']*')`;
  const testcaseRegex = new RegExp(
    `<testcase\\b(${attrs}*?)/>|<testcase\\b(${attrs}*)>([\\s\\S]*?)</testcase>`,
    "g"
  );

  let index = 0;
  for (const match of xml.matchAll(testcaseRegex)) {
    const attributesRaw = match[1] ?? match[2] ?? "";
    const body = match[3] ?? "";
    const attributes = parseAttributes(attributesRaw);

    const className = attributes.classname ?? "";
    const name = attributes.name ?? `test-${index + 1}`;
    const caseTitle = className ? `${className}::${name}` : name;
    const timeSeconds = Number(attributes.time);
    const durationMs = Number.isFinite(timeSeconds)
      ? Math.max(0, Math.round(timeSeconds * 1000))
      : undefined;

    const hasFailure = /<failure\b/i.test(body);
    const hasError = /<error\b/i.test(body);
    const isSkipped = /<skipped\b/i.test(body);
    const passed = !hasFailure && !hasError && !isSkipped;

    let errorMessage: string | undefined;
    if (!passed) {
      // Match paired or self-closing failure/error/skipped elements
      const failureMatch = body.match(
        /<(failure|error)\b([^>]*?)(?:>([\s\S]*?)<\/\1>|\/?>)/i
      );
      const skippedMatch = body.match(
        /<skipped\b([^>]*?)(?:>([\s\S]*?)<\/skipped>|\/?>)/i
      );

      if (failureMatch) {
        const attrs = parseAttributes(failureMatch[2] ?? "");
        const innerText = failureMatch[3]?.trim();
        errorMessage = attrs.message || innerText;
      } else if (skippedMatch) {
        const attrs = parseAttributes(skippedMatch[1] ?? "");
        const innerText = skippedMatch[2]?.trim();
        errorMessage = attrs.message || innerText;
      }

      if (!errorMessage) {
        errorMessage = isSkipped ? "Test skipped" : "JUnit testcase failed";
      }
    }

    results.push({
      caseTitle,
      query: caseTitle,
      passed,
      durationMs,
      externalIterationId: `${sanitizeId(caseTitle)}-${index + 1}`,
      error: errorMessage,
    });
    index += 1;
  }

  if (results.length === 0) {
    throw new Error("No <testcase> entries found in JUnit XML artifact");
  }

  return results;
}
