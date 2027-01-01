import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { pausedProxyRelaySource } from "../paused-proxy-relay.js";

// Node reads NODE_EXTRA_CA_CERTS only at process startup.
const probe = `
  ${pausedProxyRelaySource}
  const relay = await mcpjamOpenPausedMcpRelay(
    { test: { type: "http", url: process.argv[1] } },
    () => reply => process.stdout.write(reply.relayCode ?? String(reply.statusCode)),
  );
  try {
    const response = await fetch(relay.config.test.url, { method: "POST" });
    await response.text();
  } finally {
    relay.close();
  }
`;

it.skipIf(process.platform === "win32")(
  "requires a trusted relay chain and a matching hostname",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "relay-tls-"));
    const openssl = (...args: string[]) =>
      execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
    try {
      openssl(
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-keyout",
        "ca.key",
        "-out",
        "ca.pem",
        "-subj",
        "/CN=Test CA",
      );
      openssl(
        "req",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        "site.key",
        "-out",
        "site.csr",
        "-subj",
        "/CN=localhost",
      );
      writeFileSync(join(dir, "san.ext"), "subjectAltName=DNS:localhost\n");
      openssl(
        "x509",
        "-req",
        "-in",
        "site.csr",
        "-CA",
        "ca.pem",
        "-CAkey",
        "ca.key",
        "-CAcreateserial",
        "-out",
        "site.pem",
        "-days",
        "1",
        "-extfile",
        "san.ext",
      );
      let calls = 0;
      const server = createServer(
        {
          key: readFileSync(join(dir, "site.key")),
          cert: readFileSync(join(dir, "site.pem")),
        },
        (_, response) => {
          calls++;
          response.end();
        },
      );
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      try {
        const address = server.address();
        if (!address || typeof address === "string")
          throw new Error("Missing port");
        const request = async (host: string, trusted: boolean) => {
          const { stdout } = await promisify(execFile)(
            process.execPath,
            [
              "--input-type=module",
              "-e",
              probe,
              `https://${host}:${address.port}`,
            ],
            {
              env: trusted ? { NODE_EXTRA_CA_CERTS: join(dir, "ca.pem") } : {},
            },
          );
          return stdout;
        };
        expect(await request("localhost", false)).toBe(
          "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
        );
        expect(await request("127.0.0.1", true)).toBe(
          "ERR_TLS_CERT_ALTNAME_INVALID",
        );
        expect(calls).toBe(0);
        expect(await request("localhost", true)).toBe("200");
        expect(calls).toBe(1);
      } finally {
        server.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
