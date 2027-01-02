import { clientLogo } from "./CaniuseSite";
import type { HostComparisonSubject } from "@/lib/host-config-field-schema";
import type { ThemeMode } from "@/types/preferences/theme";

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;
export const CARD_INSET = 48;
export const CARD_RIGHT = CARD_WIDTH - CARD_INSET;

const STATUS_COLORS = {
  supported: "--success",
  partial: "--warning",
  unsupported: "--destructive",
  beta: "--info",
  untested: "--muted-foreground",
};

// Lucide's `flag`, the icon the page marks these clients with, on its 24px grid.
const FLAG_PATH =
  "M4 22V4a1 1 0 0 1 .4-.8A6 6 0 0 1 8 2c3 0 5 2 7.333 2q2 0 3.067-.8A1 1 0 0 1 20 4v10a1 1 0 0 1-.4.8A6 6 0 0 1 16 16c-3 0-5-2-8-2a6 6 0 0 0-4 1.528";

export function shareTextLines(
  value: string, measure: (line: string) => number, width: number, { identifier = false } = {},
) {
  let widestLine = measure(value);
  if (widestLine <= width) return [value];
  const parts = value.split(identifier ? /(?<=[-_.])(?=[\w])/u : " ");
  const separator = identifier ? "" : " ";
  let lines = [value];
  for (let index = 1; index < parts.length; index++) {
    const candidate = [parts.slice(0, index).join(separator), parts.slice(index).join(separator)];
    const widestCandidate = Math.max(...candidate.map(measure));
    if (widestCandidate < widestLine) {
      lines = candidate;
      widestLine = widestCandidate;
    }
  }
  return lines;
}

export function fitText(value: string, width: number, measure: (shown: string) => number, keepOffset = 0) {
  if (measure(value) <= width) return value;
  let shown = value;
  if (measure(value.slice(0, keepOffset + 1) + "…") > width) {
    shown = "…" + value.slice(Math.max(0, keepOffset - 4));
    if (measure(shown) <= width) return shown;
  }
  do {
    shown = shown.slice(0, -1);
  } while (shown && measure(shown + "…") > width);
  return shown + "…";
}

async function loadImage(src: string) {
  const image = new Image();
  image.src = src;
  try {
    await image.decode();
    return image;
  } catch {
    // Labels keep the export readable if a brand asset is unavailable.
    return null;
  }
}

export async function prepareShareCanvas(
  canvas: HTMLCanvasElement,
  clients: readonly HostComparisonSubject[],
  signal: AbortSignal,
  mode: ThemeMode = "dark",
) {
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Couldn't create the share image. Try again.");
  }
  const ctx = context;
  const wordmark = `/mcp_jam_${mode}.png`;
  const sources = [...new Set([
    "/caniuse-jar.webp",
    wordmark,
    ...clients.map((client) => clientLogo(client, mode)),
  ])];
  const [images] = await Promise.all([
    Promise.all(sources.map(async (src) => [src, await loadImage(src)] as const)),
    // Canvas falls back to sans-serif when the brand font can't load.
    Promise.allSettled([document.fonts.load?.('700 32px "Caniuse Instrument Sans"')]),
    document.fonts.ready,
  ]);
  if (signal.aborted) return null;

  const bySource = new Map(images);
  const styles = getComputedStyle(canvas);
  const color = (token: string) => styles.getPropertyValue(token).trim();
  const paint = (value: string) => value.startsWith("--") ? color(value) : value;
  function rect(x: number, y: number, width: number, height: number, radius: number, token: string, stroke?: string) {
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, radius);
    ctx.fillStyle = paint(token);
    ctx.fill();
    if (stroke) {
      ctx.strokeStyle = paint(stroke);
      ctx.stroke();
    }
  }
  function text(value: string, x: number, y: number, size: number, weight = 600, token = "--foreground") {
    ctx.font = `${weight} ${size}px "Caniuse Instrument Sans", sans-serif`;
    ctx.fillStyle = paint(token);
    ctx.fillText(value, x, y);
  }
  function fit(value: string, x: number, y: number, width: number, size: number, weight = 600, token = "--foreground", keepOffset = 0) {
    ctx.font = `${weight} ${size}px "Caniuse Instrument Sans", sans-serif`;
    text(fitText(value, width, (shown) => ctx.measureText(shown).width, keepOffset), x, y, size, weight, token);
  }
  function fitSize(value: string, width: number, size: number, weight: number) {
    ctx.font = `${weight} ${size}px "Caniuse Instrument Sans", sans-serif`;
    return Math.min(size, Math.floor(size * width / ctx.measureText(value).width));
  }
  function statusPill(
    label: string, x: number, y: number, maxWidth: number, height: number,
    size: number, status: keyof typeof STATUS_COLORS,
    { weight = 500, padding = Math.round(size * 0.55), minSize = 0 } = {},
  ) {
    const tint = color(STATUS_COLORS[status]);
    const mix = (role: string, base: string) => `color-mix(in oklab, ${tint} ${color(`--caniuse-status-${role}-tint`)}, ${color(base)})`;
    const available = maxWidth - padding * 2;
    const textSize = Math.max(minSize, fitSize(label, available, size, weight));
    ctx.font = `${weight} ${textSize}px "Caniuse Instrument Sans", sans-serif`;
    const labelWidth = ctx.measureText(label).width;
    const pillWidth = Math.min(labelWidth, available) + padding * 2;
    rect(x, y, pillWidth, height, Math.round(textSize * 5 / 11), mix("fill", "--card"), mix("border", "--card"));
    const baseline = Math.round(y + height / 2 + textSize / 3);
    if (labelWidth <= available) {
      text(label, x + padding, baseline, textSize, weight, mix("text", "--foreground"));
    } else {
      ctx.save();
      ctx.translate(x + padding, baseline);
      ctx.scale(available / labelWidth, 1);
      text(label, 0, 0, textSize, weight, mix("text", "--foreground"));
      ctx.restore();
    }
  }
  function image(src: string, x: number, y: number, width: number, height: number) {
    const asset = bySource.get(src);
    if (!asset || !asset.naturalWidth || !asset.naturalHeight) return;
    const scale = Math.min(width / asset.naturalWidth, height / asset.naturalHeight);
    const w = asset.naturalWidth * scale;
    const h = asset.naturalHeight * scale;
    ctx.drawImage(asset, x + (width - w) / 2, y + (height - h) / 2, w, h);
  }
  function flag(x: number, y: number, size: number) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size / 24, size / 24);
    ctx.strokeStyle = color("--info");
    ctx.lineWidth = 2.5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke(new Path2D(FLAG_PATH));
    ctx.restore();
  }
  function divider(y: number) {
    rect(CARD_INSET, y, CARD_RIGHT - CARD_INSET, 1, 0, "--border");
  }

  rect(0, 0, CARD_WIDTH, CARD_HEIGHT, 0, "--background");
  const glow = ctx.createRadialGradient(152, 310, 0, 152, 310, 520);
  glow.addColorStop(0, color("--primary"));
  glow.addColorStop(1, "transparent");
  ctx.fillStyle = glow;
  ctx.globalAlpha = mode === "light" ? 0.08 : 0.2;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  ctx.globalAlpha = 1;

  image("/caniuse-jar.webp", CARD_INSET, 39, 31, 36);
  text("caniuse.dev", 89, 69, 30, 700);
  divider(91);
  divider(549);
  image(wordmark, CARD_RIGHT - 147, 564, 147, 32);

  return { ctx, text, fit, fitSize, rect, statusPill, flag, divider, clientImage: (client: HostComparisonSubject, x: number, y: number, size: number) =>
    image(clientLogo(client, mode), x, y, size, size) };
}
