import { clientBadges, groupResults } from "./CaniuseClientMap";
import { clientLogo } from "./CaniuseSite";
import { capabilityClientAction, publicClientIdentity, type CapabilityCoverage } from "./caniuse-coverage";
import { CARD_INSET, CARD_RIGHT, prepareShareCanvas, shareTextLines } from "./caniuse-share-canvas";

export { CARD_WIDTH, CARD_HEIGHT } from "./caniuse-share-canvas";

type Client = CapabilityCoverage["rows"][number]["subject"];

function reportThumbnails(clients: readonly Client[]) {
  if (clients.length <= 4) return clients;
  const byLogo = new Map<string, Client>();
  const repeats: Client[] = [];
  for (const client of clients) {
    const logo = clientLogo(client, "dark");
    if (byLogo.has(logo)) repeats.push(client);
    else byLogo.set(logo, client);
  }
  return [...byLogo.values(), ...repeats].slice(0, 3);
}

export async function drawCaniuseReportCard(
  canvas: HTMLCanvasElement,
  title: string,
  slice: string,
  coverage: CapabilityCoverage,
  signal: AbortSignal,
  pagePath = "",
) {
  // By status, not position: RESULT_GROUPS order changes as levels are added.
  const groups = groupResults(coverage, coverage.probedRows);
  const group =
    (["supported", "partial"] as const)
      .map((status) => groups.find((entry) => entry.status === status))
      .find((entry) => entry?.clients.length) ??
    groups.find((entry) => entry.status === "unsupported");
  if (!group) return;
  const shown = reportThumbnails(group.clients);
  const flagged = new Set(
    coverage.rows
      .filter(({ evidence }) => evidence?.behindFlag)
      .map(({ subject }) => subject.hostId),
  );
  const card = await prepareShareCanvas(canvas, shown, signal);
  if (!card) return;
  const { ctx, text, fit, fitSize, rect, statusPill, flag, clientImage } = card;
  const muted = "--muted-foreground";
  const panelX = 615;
  const leftWidth = panelX - CARD_INSET - 35;
  const eventTitle = coverage.eventsMode && slice ? `${title} · ${slice}` : "";
  const eventTitleSize = eventTitle ? fitSize(eventTitle, leftWidth, 50, 700) : 0;
  if (eventTitleSize >= 46) {
    fit(eventTitle, CARD_INSET, 185, leftWidth, eventTitleSize, 700);
  } else if (slice && coverage.protocolVersion !== "") {
    fit(title, CARD_INSET, 150, leftWidth, 42, 650);
    fit(slice, CARD_INSET, 218, leftWidth, 58, 700);
  } else {
    const size = fitSize(title, leftWidth, 72, 700);
    if (size >= 58 || !title.includes(" ")) {
      fit(title, CARD_INSET, 185, leftWidth, Math.max(32, size), 700);
    } else {
      const lines = shareTextLines(title, (line) => ctx.measureText(line).width, leftWidth);
      lines.forEach((line, index) => {
        fit(line, CARD_INSET, 155 + index * 56, leftWidth, 55, 700);
      });
    }
    if (slice) text(slice, CARD_INSET, 224, 30, 650, muted);
  }
  if (coverage.score === null) {
    fit("No published client results yet.", CARD_INSET, 325, leftWidth, 30, 600, muted);
  } else {
    const ratio = `${coverage.full} of ${coverage.probed} probed clients`;
    // Leave room for the second title line or selected value above the score.
    text(`${coverage.score}%`, CARD_INSET, 393, 174, 700, "--primary");
    const ratioSize = fitSize(ratio, leftWidth, 33, 700);
    fit(ratio, CARD_INSET, 449, leftWidth, ratioSize, 700);
    ctx.font = '500 32px "Caniuse Instrument Sans", sans-serif';
    const actionLines = shareTextLines(
      capabilityClientAction(coverage),
      (line) => ctx.measureText(line).width,
      leftWidth,
    );
    actionLines.forEach((line, index) => {
      const size = fitSize(line, leftWidth, 32, 500);
      fit(line, CARD_INSET, 487 + index * 36, leftWidth, size, 500, muted);
    });
  }

  if (shown.length) {
    rect(panelX, 161, CARD_RIGHT - panelX, 321, 22, "--background", "--border");
    const label = group.status === "supported" && !coverage.messageField
      ? coverage.reporting ? "Clients reporting a value" : "Clients with support"
      : group.title;
    statusPill(label, panelX + 24, 185, CARD_RIGHT - panelX - 48, 42, 25, group.status);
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
      const behindFlag = flagged.has(client.hostId);
      if (behindFlag) flag(x + 209, y + 10, 18);
      const nameWidth = behindFlag ? 135 : 157;
      const badges = clientBadges(client, coverage);
      const name = publicClientIdentity(client).family === "chatgpt" ? "ChatGPT" : client.hostName;
      ctx.font = '700 24px "Caniuse Instrument Sans", sans-serif';
      const nameLines = shareTextLines(name, (line) => ctx.measureText(line).width, nameWidth);
      const baseline = nameLines.length === 2 ? 29 : badges.length ? 42 : 59;
      nameLines.forEach((line, index) => {
        fit(line, x + 68, y + baseline + index * 23, nameWidth, 24, 700);
      });
      if (badges.length) fit(badges.join(" · "), x + 68, y + 77, 157, 20, 500, muted);
    }
    // A still image has no tooltip, so say what the flag means. The count
    // covers the clients folded into "+N more".
    const flaggedCount = group.clients.filter(({ hostId }) => flagged.has(hostId)).length;
    if (flaggedCount) {
      flag(panelX + 24, 503, 20);
      text(
        flaggedCount === 1
          ? "1 client needs a setting turned on"
          : `${flaggedCount} clients need a setting turned on`,
        panelX + 52, 521, 22, 500, muted,
      );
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
