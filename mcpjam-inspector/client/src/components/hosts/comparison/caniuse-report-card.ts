import { clientBadges, groupResults } from "./CaniuseClientMap";
import { publicClientIdentity, type CapabilityCoverage } from "./caniuse-coverage";
import { CARD_INSET, CARD_RIGHT, prepareShareCanvas } from "./caniuse-share-canvas";

export { CARD_WIDTH, CARD_HEIGHT } from "./caniuse-share-canvas";

function titleLines(title: string, measure: (value: string) => number, width: number) {
  if (measure(title) <= width) return [title];
  const words = title.split(" ");
  let lines = [title];
  let widestLine = measure(title);
  for (let index = 1; index < words.length; index++) {
    const candidate = [words.slice(0, index).join(" "), words.slice(index).join(" ")];
    const max = Math.max(...candidate.map(measure));
    if (max < widestLine) {
      lines = candidate;
      widestLine = max;
    }
  }
  return lines;
}

export async function drawCaniuseReportCard(
  canvas: HTMLCanvasElement,
  title: string,
  slice: string,
  coverage: CapabilityCoverage,
  signal: AbortSignal,
  pagePath = "",
) {
  const [supported, partial, unsupported] = groupResults(coverage, coverage.probedRows);
  const group = supported.clients.length ? supported : partial.clients.length ? partial : unsupported;
  const shown = group.clients.slice(0, group.clients.length > 4 ? 3 : 4);
  const card = await prepareShareCanvas(canvas, shown, signal);
  if (!card) return;
  const { ctx, text, fit, rect, clientImage } = card;
  const muted = "--muted-foreground";
  const leftWidth = 532;
  if (slice) {
    fit(title, CARD_INSET, 150, leftWidth, 42, 650);
    fit(slice, CARD_INSET, 218, leftWidth, 58, 700);
  } else {
    ctx.font = '700 72px "Caniuse Instrument Sans", sans-serif';
    const lines = titleLines(title, (line) => ctx.measureText(line).width, leftWidth);
    const titleY = lines.length === 1 ? 184 : 162;
    lines.forEach((line, index) => {
      fit(line, CARD_INSET, titleY + index * 56, leftWidth, lines.length === 1 ? 72 : 55, 700);
    });
  }
  if (coverage.score === null) {
    text("No published client results yet.", CARD_INSET, 325, 30, 600, muted);
  } else {
    const metricLabel = coverage.reporting ? "Reporting coverage" : "Client adoption";
    const verb = coverage.reporting
      ? "report a value"
      : coverage.eventsMode === "any"
        ? "support a delivery mode"
        : coverage.eventsMode
          ? `support ${coverage.eventsMode} delivery`
          : "fully support this capability";
    const ratio = `${coverage.full} of ${coverage.probed} probed clients`;
    // Reserve the same space above the score whether the title wraps or not.
    text(metricLabel, CARD_INSET, 260, 27, 650);
    text(`${coverage.score}%`, CARD_INSET, 420, 174, 700, "--primary");
    text(ratio, CARD_INSET, 468, 33, 700);
    text(verb, CARD_INSET, 506, 32, 500, muted);
  }

  if (shown.length) {
    const panelX = 615;
    rect(panelX, 161, CARD_RIGHT - panelX, 321, 22, "--background", "--border");
    const label = group === supported
      ? coverage.reporting ? "Clients reporting a value" : "Clients with support"
      : group.title;
    rect(panelX + 24, 185, 318, 42, 21, "--card", "--border");
    text(label, panelX + 44, 214, 25, 700, group.token);
    const overflow = group.clients.length - shown.length;
    for (let i = 0; i < shown.length + Number(overflow > 0); i++) {
      const x = panelX + 24 + (i % 2) * 249;
      const y = 245 + Math.floor(i / 2) * 111;
      rect(x, y, 237, 99, 15, "--card", "--border");
      const client = shown[i];
      if (!client) {
        text(`+${overflow} more`, x + 19, y + 58, 26, 700);
        continue;
      }
      clientImage(client, x + 12, y + 27, 44);
      const badges = clientBadges(client, coverage);
      const name = publicClientIdentity(client).family === "chatgpt" ? "ChatGPT" : client.hostName;
      ctx.font = '700 24px "Caniuse Instrument Sans", sans-serif';
      const nameLines = titleLines(name, (line) => ctx.measureText(line).width, 157);
      const baseline = nameLines.length === 2 ? 29 : badges.length ? 42 : 59;
      nameLines.forEach((line, index) => {
        fit(line, x + 68, y + baseline + index * 23, 157, 24, 700);
      });
      if (badges.length) fit(badges.join(" · "), x + 68, y + 77, 157, 20, 500, muted);
    }
  }

  const footer = coverage.unpublished
    ? `${coverage.unpublished} without a published result`
    : `Results for all ${coverage.probed} probed clients`;
  text(footer, CARD_INSET, 589, 22, 500, muted);
  const footerEnd = CARD_INSET + ctx.measureText(footer).width;
  const pathRight = CARD_RIGHT - 147 - 24;
  ctx.textAlign = "right";
  fit(pagePath, pathRight, 589, pathRight - footerEnd - 24, 22, 650, muted);
  ctx.textAlign = "left";
}
