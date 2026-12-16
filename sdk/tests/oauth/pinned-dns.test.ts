import https from "node:https";

import { describe, expect, it } from "vitest";

import { createPinnedLookup } from "../../src/oauth/pinned-dns.js";
import type { PinnedAddress } from "../../src/oauth/pinned-dns.js";

describe("createPinnedLookup", () => {
  // A connect that fails synchronously inside the lookup callback destroys the
  // TLS socket while https.request is still building it, before the request
  // has wired its socket error listener. The error then escapes as an uncaught
  // exception and takes the hosted process down (INSPECTOR-HONO-AW). Binding to
  // a local address this host does not own is a portable way to fail there.
  it.each<[string, PinnedAddress[]]>([
    ["one address", [{ address: "127.0.0.1", family: 4 }]],
    [
      "several addresses",
      [
        { address: "127.0.0.1", family: 4 },
        { address: "127.0.0.2", family: 4 },
      ],
    ],
  ])(
    "hands a synchronous connect failure to the request's error listener (%s)",
    async (_label, addresses) => {
      const error = await new Promise<NodeJS.ErrnoException>((resolve) => {
        const request = https.request("https://mcp.example.test/", {
          lookup: createPinnedLookup(addresses),
          localAddress: "192.0.2.1",
        });
        request.on("error", resolve);
        request.end();
      });

      expect(error.code).toBe("EADDRNOTAVAIL");
    }
  );
});
