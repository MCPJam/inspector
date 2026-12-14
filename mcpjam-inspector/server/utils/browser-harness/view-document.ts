import { randomUUID } from "node:crypto";
import type { Frame, Page, Request, Route } from "playwright";
import {
  SANDBOX_VIEW_DENY_POLICY,
  sandboxViewHeaders,
} from "../sandbox-view-response.js";

function navigationFrame(request: Request): Frame | null {
  if (!request.isNavigationRequest()) return null;
  try {
    return request.frame();
  } catch {
    return null;
  }
}

/** A private, exact URL fulfilled by the host before any DNS/network access. */
export class HarnessViewDocument {
  private current?: { url: string; origin: string; policy: string };
  private readonly widgets = new Map<string, {
    url: string;
    origin: string;
    policy: string;
    html: string;
    egress: string[];
    frame?: Frame;
  }>();

  ownsHostUrl(url: string): boolean {
    return url === this.current?.url;
  }

  async serve(route: Route): Promise<boolean> {
    const request = route.request();
    const url = new URL(request.url());
    if (url.hostname.endsWith(".mcpjam-app.invalid")) {
      const widget = [...this.widgets.values()].find(({ origin }) => url.origin === origin);
      const frame = navigationFrame(request);
      const allowed = widget && !widget.frame && frame && this.current &&
        frame.parentFrame()?.url() === this.current.url && request.method() === "GET" && url.href === widget.url;
      if (allowed) widget.frame = frame;
      await route.fulfill({
        status: allowed ? 200 : 404,
        headers: sandboxViewHeaders(allowed ? widget.policy : SANDBOX_VIEW_DENY_POLICY),
        body: allowed ? widget.html : "Not Found",
      });
      return true;
    }
    if (!this.current) return false;
    if (url.origin !== this.current.origin) return false;
    const admitted =
      url.href === this.current.url && route.request().method() === "GET";
    await route.fulfill({
      status: admitted ? 200 : 404,
      headers: sandboxViewHeaders(
        admitted ? this.current.policy : SANDBOX_VIEW_DENY_POLICY,
      ),
      body: admitted
        ? "<!doctype html><html><head><meta charset='utf-8'></head><body></body></html>"
        : "Not Found",
    });
    return true;
  }

  async load(page: Page, policy: string, scripts: string[]): Promise<void> {
    const origin = `https://${randomUUID()}.mcpjam-view.invalid`;
    this.current = { origin, url: `${origin}/view`, policy };
    await page.goto(this.current.url, { waitUntil: "domcontentloaded" });
    for (const content of scripts) await page.addScriptTag({ content });
  }

  mountWidget(id: string, html: string, policy: string, egress: string[]): string {
    if (!this.current) throw new Error("The App host document has not loaded.");
    const origin = `https://${randomUUID()}.mcpjam-app.invalid`;
    const url = `${origin}/view`;
    this.widgets.set(id, {
      url, origin, html, egress,
      policy: `${policy}; frame-ancestors ${this.current.origin}`,
    });
    return url;
  }

  closeWidget(id: string): void {
    this.widgets.delete(id);
  }

  widgetEgress(frame: Frame): readonly string[] {
    for (let owner: Frame | null = frame; owner; owner = owner.parentFrame()) {
      const url = owner.url();
      const widget = [...this.widgets.values()].find((view) => view.frame === owner && view.url === url);
      if (widget) return widget.egress;
    }
    return [];
  }
}
