import type { WSEvents, WSContext } from "hono/ws";
import WebSocket from "ws";
import type { DesktopViewer } from "../../services/browserd/desktop-viewer.js";

// The gateway speaks RFB directly and enforces read-only even for a
// non-cooperating viewer. Never answer a password challenge on this path.
export function desktopVnc(viewer: DesktopViewer): WSEvents {
  let upstream: WebSocket | undefined;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function stop() {
    closed = true;
    clearTimeout(timer);
    upstream?.terminate();
  }
  async function connect(
    ws: WSContext,
    refused?: Awaited<ReturnType<DesktopViewer["grant"]>>,
  ) {
    const grant = await viewer.grant("vnc", refused);
    if (closed) return;
    const url = new URL("/v1/vnc", grant.viewerUrl);
    url.protocol = "wss:";
    const socket = new WebSocket(url, {
      headers: { "X-MCPJam-Browserd-Token": grant.access.pass },
      handshakeTimeout: 5000,
      perMessageDeflate: false,
    });
    upstream = socket;
    socket.binaryType = "arraybuffer";
    const end = () => {
      if (closed || socket !== upstream) return;
      stop();
      ws.close(1001, "Desktop stream ended");
    };
    socket.on("error", end);
    socket.on("close", end);
    socket.on("unexpected-response", (_, res) => {
      res.resume();
      if (!refused && (res.statusCode === 401 || res.statusCode === 403)) {
        upstream = undefined;
        socket.terminate();
        void connect(ws, grant).catch(() => ws.close(4503));
      } else end();
    });
    socket.on("open", () => {
      timer = setTimeout(end, grant.access.refreshAt - Date.now());
    });
    socket.on("message", (data, isBinary) => {
      if (!isBinary || !(data instanceof ArrayBuffer)) return end();
      if (!closed) ws.send(data);
    });
  }
  return {
    onOpen: (_, ws) => {
      void connect(ws).catch(() => ws.close(4503));
    },
    onMessage: ({ data }) => {
      if (upstream?.readyState === WebSocket.OPEN && typeof data !== "string")
        upstream.send(data);
    },
    onClose: stop,
    onError: stop,
  };
}
