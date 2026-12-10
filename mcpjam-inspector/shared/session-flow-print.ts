/**
 * The session flow diagram for print: the Sankey the Inspector's session
 * analysis draws, as one static SVG with its labels written in. Nothing in it
 * moves or opens, so the PDF shows the whole flow on paper.
 */
import { escapeHtml } from "./print-html";

/**
 * Per-axis colour, shared with the live diagram. The four columns are
 * independent clusterings, and giving each its own hue is what lets a ribbon
 * read as "this theme flows into that one" rather than as one mass.
 */
export const SESSION_FLOW_STAGE_COLORS = {
  goal: { node: "#7fb3a0", head: "#2f8b76" },
  behavior: { node: "#8fb0d4", head: "#3d6fa6" },
  outcome: { node: "#e08356", head: "#c2552c" },
  sentiment: { node: "#bda2d8", head: "#7a5da3" },
} as const;

type Stage = keyof typeof SESSION_FLOW_STAGE_COLORS;

export type PrintFlow = {
  stages: readonly { id: Stage; label: string }[];
  nodes: readonly { id: string; stage: Stage; label: string; count: number }[];
  links: readonly { source: string; target: string; count: number }[];
};

const WIDTH = 640;
const HEAD = 22;
const NODE = 8;
const GAP = 8;
const LABEL_GUTTER = 120;
const LABEL_CHARS = 24;

const clip = (text: string) =>
  text.length > LABEL_CHARS ? `${text.slice(0, LABEL_CHARS - 1)}…` : text;

/** The diagram as SVG markup; its height follows the tallest column. */
export function sessionFlowSvg(flow: PrintFlow): string {
  const columns = flow.stages.map((stage) =>
    flow.nodes.filter((node) => node.stage === stage.id),
  );
  const total = Math.max(
    1,
    ...columns.map((nodes) => nodes.reduce((n, node) => n + node.count, 0)),
  );
  const rows = Math.max(1, ...columns.map((nodes) => nodes.length));
  const scale = 240 / total;
  const height = HEAD + total * scale + (rows - 1) * GAP;
  const step =
    (WIDTH - LABEL_GUTTER - NODE) / Math.max(1, flow.stages.length - 1);

  const place = new Map<
    string,
    { x: number; y: number; out: number; in: number }
  >();
  columns.forEach((nodes, i) => {
    let y = HEAD;
    for (const node of nodes) {
      place.set(node.id, { x: i * step, y, out: y, in: y });
      y += node.count * scale + GAP;
    }
  });

  const ribbons = [...flow.links]
    .sort(
      (a, b) =>
        (place.get(a.source)?.y ?? 0) - (place.get(b.source)?.y ?? 0) ||
        (place.get(a.target)?.y ?? 0) - (place.get(b.target)?.y ?? 0),
    )
    .map((link) => {
      const from = place.get(link.source);
      const to = place.get(link.target);
      if (!from || !to) return "";
      const thick = link.count * scale;
      const x0 = from.x + NODE;
      const x1 = to.x;
      const mid = (x0 + x1) / 2;
      const y0 = from.out;
      const y1 = to.in;
      from.out += thick;
      to.in += thick;
      return `<path d="M${x0},${y0}C${mid},${y0} ${mid},${y1} ${x1},${y1}L${x1},${y1 + thick}C${mid},${y1 + thick} ${mid},${y0 + thick} ${x0},${y0 + thick}Z" fill="#9a9a9a" fill-opacity="0.28"/>`;
    });

  const heads = flow.stages.map(
    (stage, i) =>
      `<text x="${i * step}" y="12" font-size="9" font-weight="600" fill="${SESSION_FLOW_STAGE_COLORS[stage.id].head}">${escapeHtml(stage.label)}</text>`,
  );
  const nodes = flow.nodes.flatMap((node) => {
    const at = place.get(node.id);
    if (!at) return [];
    const h = node.count * scale;
    return [
      `<rect x="${at.x}" y="${at.y}" width="${NODE}" height="${h}" fill="${SESSION_FLOW_STAGE_COLORS[node.stage].node}"/>`,
      `<text x="${at.x + NODE + 3}" y="${at.y + Math.min(h, 12) / 2 + 3}" font-size="7.5" fill="#1a1a1a">${escapeHtml(clip(node.label))} <tspan fill="#5c5c5c">${node.count}</tspan></text>`,
    ];
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${Math.ceil(height)}" role="img" aria-label="Session flow from goal to sentiment">${ribbons.join("")}${nodes.join("")}${heads.join("")}</svg>`;
}
