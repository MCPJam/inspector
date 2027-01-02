// Preloaded into the real Inspector server: it may only reach this machine.
// Each refused connection is appended to a file that the check reads.
import { appendFileSync } from "node:fs";
import net from "node:net";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "0.0.0.0", "::"]);
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  // net.connect passes a normalized [options, callback] array.
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host =
    first && typeof first === "object"
      ? first.path
        ? null
        : (first.host ?? "localhost")
      : typeof args[1] === "string"
        ? args[1]
        : typeof first === "number"
          ? "localhost"
          : null;
  if (host !== null && !LOOPBACK.has(host)) {
    appendFileSync(process.env.INTERRUPT_BLOCKED_LOG, `${host}\n`);
    process.nextTick(() =>
      this.destroy(new Error(`Blocked network access to ${host}`)),
    );
    return this;
  }
  return connect.apply(this, args);
};
