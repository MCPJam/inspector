/**
 * A page's accessibility tree, read back from the indented text both browsers
 * give: Playwright's `ariaSnapshot({ mode: "ai" })` and the hosted browser's
 * a11y observation. Both write one node per line,
 *
 *     - button "Edit" [ref=f14e10] [cursor=pointer]
 *     - textbox "Message": draft text
 *     - iframe [ref=f6e222]:
 *       - iframe [ref=f12e2]:
 *
 * with children indented two spaces deeper and child frames spliced in under
 * their `iframe` node. A ref is what the same browser can act on.
 */

export type A11yNode = {
  role: string;
  name?: string;
  /** What follows the colon: a field's value, or a node's own text. */
  text?: string;
  ref?: string;
  children: A11yNode[];
};

const ENTRY = /^([A-Za-z][\w-]*)(?: ("(?:[^"\\]|\\.)*"))?((?: ?\[[^\]]*\])*)(?::\s?(.*))?$/;

/** A YAML scalar as written: double-quoted (JSON), single-quoted or plain. */
function scalar(raw: string): string {
  const value = raw.trim();
  if (value.startsWith('"')) {
    try {
      return String(JSON.parse(value));
    } catch {
      return value;
    }
  }
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replace(/''/g, "'");
  return value;
}

/** A line's entry with a YAML single-quoted wrapper taken off. */
function unwrap(body: string): string {
  if (!body.startsWith("'")) return body;
  const end = body.lastIndexOf("'");
  if (end <= 0) return body;
  return body.slice(1, end).replace(/''/g, "'") + body.slice(end + 1);
}

export function parseA11yTree(text: string): A11yNode[] {
  const roots: A11yNode[] = [];
  const open: { indent: number; node: A11yNode }[] = [];
  for (const line of text.split("\n")) {
    const item = /^(\s*)- (.*)$/.exec(line);
    if (!item) continue;
    const match = ENTRY.exec(unwrap(item[2]!.trimEnd()));
    // `/url:` and the like describe the node above; they are not nodes.
    if (!match) continue;
    const [, role, quotedName, attributes, rest] = match;
    const ref = /\bref=([A-Za-z0-9]+)/.exec(attributes ?? "")?.[1];
    const value = rest === undefined ? "" : scalar(rest);
    const node: A11yNode = {
      role: role!,
      ...(quotedName ? { name: scalar(quotedName) } : {}),
      ...(value ? { text: value } : {}),
      ...(ref ? { ref } : {}),
      children: [],
    };
    const indent = item[1]!.length;
    while (open.length > 0 && open[open.length - 1]!.indent >= indent) open.pop();
    (open.length > 0 ? open[open.length - 1]!.node.children : roots).push(node);
    open.push({ indent, node });
  }
  return roots;
}

/** Every node under `nodes`, in document order. */
export function* walkA11y(nodes: readonly A11yNode[]): Generator<A11yNode> {
  for (const node of nodes) {
    yield node;
    yield* walkA11y(node.children);
  }
}

/** What a person reads on a node: its name and its own text. */
export function nodeWords(node: A11yNode): string {
  return [node.name, node.text].filter(Boolean).join(" ");
}
