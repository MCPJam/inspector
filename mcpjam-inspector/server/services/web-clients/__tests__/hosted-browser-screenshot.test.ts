/**
 * The hosted browser's picture of the page comes from the daemon's own
 * observation, and only of a page on the vendor's sites.
 */
import { describe, expect, it, vi } from "vitest";
import { WEB_CLIENT_SITES } from "@/shared/web-clients";
import { sessionBrowserScreenshot } from "../hosted-browser";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString("base64");

function capture(response: unknown) {
  const sendCommand = vi.fn(async () => response);
  const shoot = sessionBrowserScreenshot({
    handle: { client: { sendCommand } as never, bootId: "boot-1" },
    sessionId: "session-1",
    sites: WEB_CLIENT_SITES.claude,
  });
  return { shoot, sendCommand };
}

describe("sessionBrowserScreenshot", () => {
  it("returns the daemon's JPEG of a page on the vendor's sites", async () => {
    const { shoot, sendCommand } = capture({
      status: "ok",
      bootId: "boot-1",
      result: { ok: true, output: { url: "https://claude.ai/chat/abc", screenshot: JPEG } },
    });
    const shot = await shoot();
    expect(shot.mediaType).toBe("image/jpeg");
    expect([...shot.data]).toEqual([0xff, 0xd8, 0xff, 0xe0]);
    expect(sendCommand).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "session-1", action: { kind: "observe", mode: "screenshot" } }),
      "boot-1",
    );
  });

  it("gives no picture of a page off the vendor's sites", async () => {
    const { shoot } = capture({
      status: "ok",
      bootId: "boot-1",
      result: { ok: true, output: { url: "https://mcpjam.authkit.app/sign-in", screenshot: JPEG } },
    });
    await expect(shoot()).rejects.toMatchObject({ code: "site_blocked" });
  });

  it("gives no picture while a person holds the browser", async () => {
    const { shoot } = capture({ status: "lease_blocked", lease: "held", bootId: "boot-1" });
    await expect(shoot()).rejects.toMatchObject({ code: "person_has_browser" });
  });
});
