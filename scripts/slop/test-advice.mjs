import { parse, typescript, walk } from "./parse.mjs";

export const isClientTest = (path) =>
  /^mcpjam-inspector\/client\/.*__tests__\/.*\.test\.tsx?$/.test(path);

const advice = {
  sleep: "Use itWithClock or settle a deferred reply.",
  clock: "Fix the date with itWithClock or supply a timestamp.",
  random: "Use a seeded draw from checkProperty.",
  poll: "Prefer findBy for visible changes or await the event itself.",
  "test-id": "Prefer a role, label or text a person can find.",
  timeout: "Check test:diagnose before extending the timeout.",
  examples: "Consider checkProperty for a large table of input combinations.",
};

function counts(path, text) {
  const ts = typescript();
  const totals = Object.fromEntries(Object.keys(advice).map((key) => [key, 0]));
  walk(parse(path, text), (node) => {
    if (
      ts.isNewExpression(node) &&
      node.expression.getText() === "Date" &&
      !node.arguments?.length
    )
      totals.clock++;
    if (!ts.isCallExpression(node)) return;
    const callee = node.expression;
    const call = callee.getText();
    const name = ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : call;
    const [first, second, third] = node.arguments;
    if (name === "waitFor") totals.poll++;
    if (/^(get|query|find)(All)?ByTestId$/.test(name)) totals["test-id"]++;
    if (call === "Math.random") totals.random++;
    if (call === "Date.now" || call === "Date") totals.clock++;
    if (
      name === "setTimeout" &&
      ts.findAncestor(
        node,
        (p) => ts.isNewExpression(p) && p.expression.getText() === "Promise",
      )
    )
      totals.sleep++;
    if (name === "it" || name === "test") {
      if (
        (third && ts.isNumericLiteral(third)) ||
        [second, third].some(
          (arg) =>
            arg &&
            ts.isObjectLiteralExpression(arg) &&
            arg.properties.some((p) => p.name?.getText() === "timeout"),
        )
      )
        totals.timeout++;
    }
    if (
      (call === "it.each" || call === "test.each") &&
      first &&
      ts.isArrayLiteralExpression(first) &&
      first.elements.length >= 10
    )
      totals.examples++;
  });
  return totals;
}

// Count increases only. A test may deliberately exercise real elapsed time.
export function testAdvice(path, before, after) {
  const previous = counts(path, before);
  const current = counts(path, after);
  return Object.entries(advice).flatMap(([key, fix]) => {
    const delta = current[key] - previous[key];
    return delta > 0 ? [`- \`${path}\` ${key} +${delta}. ${fix}`] : [];
  });
}
