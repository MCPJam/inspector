import type { ThemeMode } from "@/types/preferences/theme";
import { NOT_SUPPORTED, type HostComparisonSubject, type HostConfigFieldDef } from "@/lib/host-config-field-schema";
import { getCaniuseSupportLabel, type CaniuseSupportLevel } from "./caniuse-capability-catalog";
import { capabilityResults, publicClientIdentity } from "./caniuse-coverage";
import { modelVisibilityShareLabel } from "./caniuse-model-visibility";
import { CARD_INSET, CARD_RIGHT, prepareShareCanvas, shareTextLines } from "./caniuse-share-canvas";
import { isSupportField } from "./support-level";

const MAX_CLIENTS = 4;
const MAX_ROWS = 5;

type ImageCell = { status: Exclude<CaniuseSupportLevel, "neutral"> | "value"; label: string };

function scalarCell(value: unknown, field: HostConfigFieldDef): ImageCell {
  if (value === undefined || value === NOT_SUPPORTED) {
    const status = value === undefined ? "untested" : "unsupported";
    return { status, label: getCaniuseSupportLabel(status, field.id) };
  }
  if (field.kind.kind === "style-variable" && value && typeof value === "object") {
    const label = "same" in value
      ? String(value.same)
      : `Light ${"light" in value ? value.light ?? "—" : "—"}\nDark ${"dark" in value ? value.dark ?? "—" : "—"}`;
    return { status: "value", label };
  }
  return { status: "value", label: value === "" ? '""' : String(value) };
}

function supportCells(field: HostConfigFieldDef, clients: readonly HostComparisonSubject[], slice?: string): ImageCell[] {
  const values = field.id.startsWith("supportedProtocolVersions") && field.kind.kind === "boolean"
    ? clients.map(({ config }) => {
        const value = field.read(config);
        if (value === undefined) return "untested";
        return value === true ? "supported" : "unsupported";
      })
    : capabilityResults(field, clients, slice).rows.map(({ status }) => status);
  return values.map((level) => {
    const status = level === "neutral" ? "unsupported" : level;
    return { status, label: getCaniuseSupportLabel(status, field.id) };
  });
}

export function comparisonImageRows(fields: readonly HostConfigFieldDef[], clients: readonly HostComparisonSubject[]) {
  const rows = fields.flatMap((field) => {
    const support = isSupportField(field);
    const slices = field.kind.kind === "mode-set" ? field.kind.modes : [undefined];
    return slices.map((slice) => {
      const cells = support
        ? supportCells(field, clients, slice)
        : clients.map((client) => {
            if (field.kind.kind === "model-visibility") {
              const label = modelVisibilityShareLabel(client, field.kind.part);
              return scalarCell(label || undefined, field);
            }
            return scalarCell(field.read(client.config), field);
          });
      const published = cells.filter(({ status }) => status !== "untested");
      const known = new Set(published.map(({ label, status }) => `${status}:${label}`));
      const difference = known.size > 1 ? 2 : known.size && published.length < cells.length ? 1 : 0;
      const label = slice ? `${field.label} · ${slice[0].toUpperCase()}${slice.slice(1)}` : field.label;
      return { label, support, difference, known: known.size > 0, cells };
    });
  });
  const differences = rows.filter((row) => row.difference > 0);
  return differences.length
    ? differences.sort((a, b) => b.difference - a.difference || Number(b.support) - Number(a.support))
    : rows.filter((row) => row.known);
}

export function measuredDifferenceOffset(line: string, peers: readonly string[]) {
  // Keep the first difference from the closest match when the value is clipped.
  let offset = 0;
  for (const peer of peers) {
    if (peer === line) continue;
    let index = 0;
    while (index < line.length && line[index] === peer[index]) index++;
    offset = Math.max(offset, index);
  }
  return offset;
}

export async function drawCaniuseComparisonCard(
  canvas: HTMLCanvasElement,
  selected: readonly HostComparisonSubject[],
  fields: readonly HostConfigFieldDef[],
  query: string,
  signal: AbortSignal,
  mode: ThemeMode = "dark",
) {
  const clients = selected.slice(0, MAX_CLIENTS);
  const rows = comparisonImageRows(fields, clients);
  const card = await prepareShareCanvas(canvas, clients, signal, mode);
  if (!card) return;
  const { ctx, text, fit, fitSize, rect, statusPill, divider, clientImage } = card;
  const muted = "--muted-foreground";
  text("MCP capability comparison", CARD_INSET, 155, 52, 700);
  const difference = rows.some((row) => row.difference === 2);
  const subtitle = difference
    ? "Where the clients differ"
    : rows.length && clients.length > 1
      ? rows.every((row) => row.support && !row.difference)
        ? "Matching support across these clients"
        : "Matching results across these clients"
      : "Capability support";
  text(subtitle, CARD_INSET, 193, 26, 600, "--primary");
  if (query) {
    const queryWidth = CARD_RIGHT - CARD_INSET - ctx.measureText(subtitle).width - 32;
    ctx.textAlign = "right";
    // `q` comes from the URL; capping it keeps fit's per-character trim short.
    fit(`Search: ${query.slice(0, 120)}`, CARD_RIGHT, 193, queryWidth, 23, 500, muted);
    ctx.textAlign = "left";
  }
  const fieldWidth = 248;
  const clientWidth = (CARD_RIGHT - CARD_INSET - fieldWidth) / clients.length;
  const clientX = (i: number) => CARD_INSET + fieldWidth + i * clientWidth;
  clients.forEach((client, i) => {
    const x = clientX(i);
    const { family, surface, mode } = publicClientIdentity(client);
    const name = family === "chatgpt" ? "ChatGPT" : client.hostName;
    const label = family === "chatgpt" ? `${surface} · ${mode}` : surface;
    clientImage(client, x, 219, 39);
    const nameWidth = clientWidth - 51;
    const nameSize = Math.max(16, fitSize(name, nameWidth, 21, 700));
    fit(name, x + 46, 236, nameWidth, nameSize, 700);
    fit(label, x + 46, 260, nameWidth, 18, 500, muted);
  });
  divider(275);

  if (!rows.length) text("No published results match this comparison.", CARD_INSET, 340, 29, 600, muted);
  rows.slice(0, MAX_ROWS).forEach((row, i) => {
    const y = 280 + i * 50;
    if (row.difference === 2) rect(CARD_INSET, y + 2, 4, 44, 2, "--primary");
    const labelWidth = fieldWidth - 25;
    ctx.font = '650 23px "Caniuse Instrument Sans", sans-serif';
    const labelLines = shareTextLines(row.label, (line) => ctx.measureText(line).width, labelWidth, {
      identifier: row.label.startsWith("--"),
    });
    labelLines.forEach((line, index) => {
      const twoLines = labelLines.length === 2;
      fit(line, CARD_INSET + 15, y + (twoLines ? 21 + index * 21 : 30), labelWidth, twoLines ? 20 : 23, 650);
    });
    const measuredLines = row.cells.filter(({ status }) => status === "value").map(({ label }) => label.split("\n", 2));
    row.cells.forEach(({ label, status }, index) => {
      const x = clientX(index);
      if (status !== "value") {
        statusPill(label, x, y + 3, clientWidth - 10, 42, 36, status, {
          weight: 700, padding: 12, minSize: 32,
        });
        return;
      }
      const width = clientWidth - 30;
      rect(x, y + 7, width + 20, 34, 8, "--card", "--border");
      const lines = label.split("\n", 2);
      lines.forEach((line, i) => {
        const offset = measuredDifferenceOffset(line, measuredLines.flatMap((peer) => peer[i] ?? []));
        const twoLines = lines.length === 2;
        fit(line, x + 10, y + (twoLines ? 21 + i * 15 : 30), width, twoLines ? 14 : 19, 650, "--foreground", offset);
      });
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
