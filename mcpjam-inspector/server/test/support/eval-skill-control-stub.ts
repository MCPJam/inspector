import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { evalSkillPins, type EvalSkillPin } from "../../services/evals/server-skill-manifest.js";

export async function startEvalSkillControlStub(serverId: string, serverUrl: string) {
  const state: { currentPin?: EvalSkillPin; denied: boolean; originStatus: number } = {
    denied: false,
    originStatus: 200,
  };
  const blobs = new Map<string, Buffer>();
  const calls: string[] = [];
  const hash = (text: string) => createHash("sha256").update(text).digest("hex");
  let controlUrl = "";
  const control = createServer(async (req, res) => {
    if (req.method === "GET" && req.url?.startsWith("/artifact/")) {
      const key = decodeURIComponent(req.url.slice("/artifact/".length));
      const bytes = blobs.get(key);
      res.statusCode = bytes ? 200 : 404;
      res.end(bytes);
      return;
    }
    if (req.headers.authorization !== "Bearer test-bearer") {
      res.writeHead(403).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const input = JSON.parse(Buffer.concat(chunks).toString());
    const json = (value: unknown) =>
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (req.url?.endsWith("/store-replay-config")) return json({ ok: true });
    if (req.url?.endsWith("/runs/replay-config")) {
      return json({
        ok: true,
        replayConfig: {
          runId: input.runId,
          suiteId: "suite-1",
          servers: [{ serverId: serverId, config: { url: serverUrl } }],
        },
      });
    }
    if (req.headers["x-inspector-service-token"] !== "loopback-test-service-token") {
      res.writeHead(403).end();
      return;
    }
    const fileKey = `${input.versionId}/${input.path}`;
    const ready = {
      status: "ready",
      url: `${controlUrl}/artifact/${encodeURIComponent(fileKey)}`,
    };
    const action = req.url?.split("/").at(-1) ?? "";
    calls.push(action);
    switch (action) {
      case "origin":
        if (state.originStatus !== 200) return res.writeHead(state.originStatus).end();
        return json({ connectionFingerprint: "origin", url: serverUrl });
      case "confirm":
      case "observe": {
        const manifest = req.url.endsWith("confirm")
          ? input.manifest
          : input.observations[0].manifest;
        const versionHash = hash(JSON.stringify(manifest));
        [state.currentPin] = evalSkillPins.parse([
          {
            selectionId: "picked",
            versionId: versionHash,
            versionHash,
            serverId: serverId,
            manifest,
          },
        ]);
        return json(
          req.url?.endsWith("confirm") ? state.currentPin : { observationId: "observed" },
        );
      }
      case "lookup":
        if (state.denied) return res.writeHead(403).end();
        return json(
          blobs.has(fileKey) ? ready : { status: "unread", connectionFingerprint: "origin" },
        );
      case "persist":
        blobs.set(fileKey, Buffer.from(input.bytesBase64, "base64"));
        return json(ready);
      default:
        res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => control.listen(0, "127.0.0.1", resolve));
  const address = control.address();
  if (!address || typeof address === "string") throw new Error("Missing loopback address.");
  controlUrl = `http://127.0.0.1:${address.port}`;

  return {
    url: controlUrl,
    state,
    blobs,
    calls,
    close: () =>
      new Promise<void>((resolve, reject) =>
        control.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}
