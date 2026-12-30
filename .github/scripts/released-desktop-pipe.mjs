// Disposable, opt-in native QA only. Chrome DevTools Protocol on inherited
// descriptors 3/4. No listening port and no page content in workflow output.
import { APP_LOAD_STALL_CODES } from "../../mcpjam-inspector/shared/app-load-stall.ts";

const appPath =
  /^\/(?:(?:p\/[A-Za-z0-9_-]+\/)?(?:home|playground|servers|tools)\/?)?$/;
// Only local classifications leave the channel. Never use an exception
// message, target URL, CDP error or session identifier as a diagnostic.
class ProbeFailure extends Error {
  constructor(stage, message = "Desktop pipe unavailable") {
    super(message);
    this.stage = stage;
  }
}

function pageSelection(infos, port) {
  if (
    !Array.isArray(infos) ||
    infos.some((info) => typeof info?.type !== "string")
  )
    return { stage: "targets_invalid" };
  const pages = infos.filter((info) => {
    if (info.type !== "page" || !URL.canParse(info.url)) return false;
    const url = new URL(info.url);
    return (
      !url.username &&
      !url.password &&
      url.origin === "http://127.0.0.1:" + port &&
      appPath.test(url.pathname)
    );
  });
  if (pages.length > 1) return { stage: "page_ambiguous" };
  if (!pages.length)
    return {
      stage: infos.some((info) => info.type === "page")
        ? "page_blocked"
        : "page_absent",
    };
  const id = pages[0].targetId;
  return typeof id === "string" && id ? { id } : { stage: "targets_invalid" };
}

export function selectPage(infos, port) {
  return pageSelection(infos, port).id;
}

function channel(input, output) {
  let seq = 0,
    buffer = "",
    closed;
  const pending = new Map();
  function close(reason = "closed") {
    closed ??= reason === "invalid" ? "invalid" : "closed";
    for (const finish of pending.values()) finish(undefined, undefined, closed);
    buffer = "";
  }
  input.on("error", () => close());
  output.on("error", () => close());
  output.on("end", () => close());
  output.on("close", () => close());
  output.setEncoding("utf8");
  output.on("data", (chunk) => {
    if (closed) return;
    buffer += chunk;
    if (buffer.length > 1024 * 1024) return close("invalid");
    let split;
    while ((split = buffer.indexOf("\0")) !== -1) {
      const frame = buffer.slice(0, split);
      buffer = buffer.slice(split + 1);
      try {
        const { id, result, sessionId, error } = JSON.parse(frame);
        pending.get(id)?.(result, sessionId, error ? "rejected" : undefined);
      } catch {
        return close("invalid");
      }
    }
  });
  function call(step, method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(
        () => finish(undefined, undefined, "timeout"),
        2500,
      );
      function finish(result, session, reason) {
        clearTimeout(timer);
        pending.delete(id);
        if (!reason && result && sessionId === session) resolve(result);
        else reject(new ProbeFailure(step + "_" + (reason ?? "invalid")));
      }
      if (closed || !input.writable)
        return finish(undefined, undefined, closed ?? "closed");
      pending.set(id, finish);
      try {
        input.write(JSON.stringify({ id, method, params, sessionId }) + "\0");
      } catch {
        close();
      }
    });
  }
  return { close, call };
}

// A listed target can still be showing a different document. Only a
// denial code or boolean action result crosses back from this expression.
const denial = [
  "scope_frame",
  "scope_blank",
  "scope_error_document",
  "scope_opaque",
  "scope_origin",
  "scope_path",
  "scope_credentials",
];

function guardedAction(origin, path, action) {
  if (window !== top) return 0;
  if (location.protocol === "about:" && location.pathname === "blank") return 1;
  if (location.protocol === "chrome-error:") return 2;
  if (location.origin === "null" || window.origin === "null") return 3;
  if (location.origin !== origin) return 4;
  if (!path.test(location.pathname)) return 5;
  // The origin excludes userinfo. Recheck the selection rule after navigation.
  const url = new URL(location.href);
  if (url.username || url.password) return 6;
  const value = action();
  const boolean = (result) => (typeof result === "boolean" ? result : null);
  return value instanceof Promise ? value.then(boolean) : boolean(value);
}

export function openDesktopPipe(child, port) {
  const { call, close } = channel(child.stdio[3], child.stdio[4]);
  let session;
  let failure;
  // exerciseTools replaces exceptions with a fixed tool stage. The workflow
  // then asks for a snapshot, which must never attach to a replacement page.
  async function evaluate(expression) {
    if (failure) throw failure;
    try {
      return await evaluateOnce(expression);
    } catch (error) {
      failure ??=
        error instanceof ProbeFailure
          ? error
          : new ProbeFailure("probe_unavailable");
      close();
      throw failure;
    }
  }
  async function evaluateOnce(expression) {
    if (!session) {
      const { targetInfos } = await call("targets", "Target.getTargets");
      const { id: targetId, stage } = pageSelection(targetInfos, port);
      if (!targetId) throw new ProbeFailure(stage, "Packaged window not found");
      const attached = await call("attach", "Target.attachToTarget", {
        targetId,
        flatten: true,
      });
      if (typeof attached.sessionId !== "string" || !attached.sessionId)
        throw new ProbeFailure("attach_invalid", "Packaged window unavailable");
      session = attached.sessionId;
    }
    // The target can navigate after attachment. Recheck in the same JS task
    // as the action. Expressions are fixed test code, never workflow inputs.
    const response = await call(
      "evaluate",
      "Runtime.evaluate",
      {
        expression: `(${guardedAction.toString()})(${JSON.stringify("http://127.0.0.1:" + port)}, ${appPath}, () => (${expression}))`,
        returnByValue: true,
        awaitPromise: true,
      },
      session,
    );
    if (
      response.exceptionDetails ||
      typeof response.result?.value !== "boolean"
    )
      throw new ProbeFailure(
        response.exceptionDetails
          ? "evaluate_exception"
          : Number.isInteger(response.result?.value)
            ? (denial[response.result.value] ?? "evaluate_invalid")
            : "evaluate_invalid",
        "Invalid desktop response",
      );
    return response.result.value;
  }
  async function stage() {
    try {
      const card =
        "document.querySelector('[data-testid=startup-recovery-card]')";
      if (await evaluate("!!" + card)) {
        for (const code of APP_LOAD_STALL_CODES) {
          if (
            await evaluate(card + "?.dataset.stage===" + JSON.stringify(code))
          )
            return code;
        }
        return "unknown_card";
      }
      return (await evaluate(
        "!!document.getElementById('root')?.childElementCount",
      ))
        ? "mounted"
        : "empty_root";
    } catch (error) {
      return error instanceof ProbeFailure ? error.stage : "probe_unavailable";
    }
  }
  return { evaluate, close, stage };
}
