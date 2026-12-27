import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { lintIdJag } from "@/lib/xaa/idjag-lint";
import { IdJagInspector } from "../IdJagInspector";

vi.mock("@/components/ui/json-editor", () => ({
  ScrollableJsonView: () => null,
}));

// PP-447: the panel counts the wrong claims but doesn't say which they are.
it.fails("says which claim is wrong, and why", () => {
  const decoded = { header: {}, payload: {}, signature: "", issues: [] };
  const wrong = lintIdJag(decoded.header, decoded.payload).find(
    ({ status }) => status === "fail",
  )!;
  render(
    <IdJagInspector
      rawJwt="a.b.c"
      decoded={decoded}
      negativeTestMode="valid"
    />,
  );
  expect(screen.getByTestId(`idjag-lint-${wrong.id}`)).toHaveTextContent(
    wrong.detail,
  );
});
