import type { HostComparisonSubject, HostConfigFieldDef } from "@/lib/host-config-field-schema";
import { getCaniuseSupportLabel } from "./caniuse-capability-catalog";
import { capabilityResults, publicClientIdentity } from "./caniuse-coverage";
import { CARD_INSET, CARD_RIGHT, prepareShareCanvas } from "./caniuse-share-canvas";
import { isSupportField } from "./support-level";

const MAX_CLIENTS = 4;
const MAX_ROWS = 5;

export function comparisonImageRows(fields: readonly HostConfigFieldDef[], clients: readonly HostComparisonSubject[]) {
  const rows = fields.filter(isSupportField).flatMap((field) => {
    const slices = field.kind.kind === "mode-set" ? field.kind.modes : [undefined];
    return slices.map((slice) => {
      const values = field.id.startsWith("supportedProtocolVersions") && field.kind.kind === "boolean"
        ? clients.map(({ config }) => {
            const value = field.read(config);
            if (value === undefined) return "unknown";
            return value === true ? "supported" : "unsupported";
          })
        : capabilityResults(field, clients, slice).rows.map(({ status }) => status);
      const labels = values.map((status) => getCaniuseSupportLabel(status, field.id));
      const known = new Set(labels.filter((_, i) => values[i] !== "unknown"));
      const difference = known.size > 1 ? 2 : known.size && values.includes("unknown") ? 1 : 0;
      const label = slice ? `${field.label} · ${slice[0].toUpperCase()}${slice.slice(1)}` : field.label;
      return { label, difference, known: known.size > 0, cells: values.map((status, i) => ({ status, label: labels[i] })) };
    });
  });
  const differences = rows.filter((row) => row.difference > 0);
  return differences.length
    ? differences.sort((a, b) => b.difference - a.difference)
    : rows.filter((row) => row.known);
}

export async function drawCaniuseComparisonCard(
  canvas: HTMLCanvasElement,
  selected: readonly HostComparisonSubject[],
  fields: readonly HostConfigFieldDef[],
  query: string,
  signal: AbortSignal,
) {
  const clients = selected.slice(0, MAX_CLIENTS);
  const rows = comparisonImageRows(fields, clients);
  const card = await prepareShareCanvas(canvas, clients, signal);
  if (!card) return;
  const { text, fit, rect, divider, clientImage } = card;
  const muted = "--muted-foreground";
  text("MCP capability comparison", CARD_INSET, 155, 52, 700);
  const difference = rows.some((row) => row.difference);
  const subtitle = difference
    ? "Where the clients differ"
    : rows.length && clients.length > 1
      ? "Matching support across these clients"
      : "Capability support";
  text(subtitle, CARD_INSET, 193, 26, 600, "--primary");
  if (query) fit(`Search: ${query}`, 593, 193, 559, 23, 500, muted);
  const fieldWidth = 326;
  const clientWidth = (CARD_RIGHT - CARD_INSET - fieldWidth) / clients.length;
  const clientX = (i: number) => CARD_INSET + fieldWidth + i * clientWidth;
  clients.forEach((client, i) => {
    const x = clientX(i);
    const { family, surface, mode } = publicClientIdentity(client);
    const name = family === "chatgpt" ? "ChatGPT" : client.hostName;
    const label = family === "chatgpt" ? `${surface} · ${mode}` : surface;
    clientImage(client, x, 219, 39);
    fit(name, x + 49, 236, clientWidth - 56, 21, 700);
    fit(label, x + 49, 260, clientWidth - 56, 18, 500, muted);
  });
  divider(275);

  if (!rows.length) text("No published support results match this comparison.", CARD_INSET, 340, 29, 600, muted);
  rows.slice(0, MAX_ROWS).forEach((row, i) => {
    const y = 280 + i * 50;
    if (row.difference === 2) rect(CARD_INSET, y + 2, 4, 44, 2, "--primary");
    fit(row.label, CARD_INSET + 15, y + 30, fieldWidth - 25, 23, 650);
    row.cells.forEach(({ label, status }, index) => {
      const x = clientX(index);
      const color = status === "supported" ? "--success"
        : status === "partial" ? "--warning"
          : status === "unknown" ? muted
            : "--destructive";
      rect(x, y + 7, Math.min(163, clientWidth - 12), 34, 8, "--card", "--border");
      fit(label, x + 10, y + 30, Math.min(143, clientWidth - 30), 19, 650, color);
    });
    divider(y + 49);
  });

  const shownRows = Math.min(rows.length, MAX_ROWS);
  const shown = [
    selected.length > clients.length ? `${clients.length} of ${selected.length} clients` : "",
    rows.length > shownRows ? `${shownRows} of ${rows.length} ${difference ? "differences" : "results"} shown` : "",
  ].filter(Boolean).join(" · ");
  text("caniuse.dev/compare", CARD_INSET, 589, 22, 650, muted);
  if (shown) fit(shown, 325, 589, 635, 22, 500, muted);
}
