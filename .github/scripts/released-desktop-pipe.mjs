// Disposable, opt-in native QA only. Chrome DevTools Protocol on inherited
// descriptors 3/4. No listening port and no page content in workflow output.
import { APP_LOAD_STALL_CODES } from "../../mcpjam-inspector/shared/app-load-stall.ts";

const appPath =
  /^\/(?:(?:p\/[A-Za-z0-9_-]+\/)?(?:home|playground|servers|tools)\/?)?$/;
function pageSelection(infos, port) {
  const pages = infos.filter((info) => info.type === "page");
  if (!pages.length) return { failure: "no_page" };
  const local = pages.filter((info) => {
    if (!URL.canParse(info.url)) return false;
    const url = new URL(info.url);
    return (
      !url.username &&
      !url.password &&
      url.origin === "http://127.0.0.1:" + port
    );
  });
  if (!local.length) return { failure: "no_app_origin" };
  const allowed = local.filter(({ url }) => appPath.test(new URL(url).pathname));
  if (!allowed.length) return { failure: "no_allowed_route" };
  if (allowed.length > 1) return { failure: "ambiguous_page" };
  return { targetId: allowed[0].targetId };
}

export function selectPage(infos, port) {
  return pageSelection(infos, port).targetId;
}

function channel(input, output) {
  let seq = 0,
    buffer = "",
    closed = false;
  const pending = new Map();
  function close() {
    closed = true;
    for (const finish of pending.values()) finish();
    buffer = "";
  }
  input.on("error", close);
  output.on("error", close);
  output.on("end", close);
  output.setEncoding("utf8");
  output.on("data", (chunk) => {
    if (closed) return;
    buffer += chunk;
    if (buffer.length > 1024 * 1024) return close();
    let split;
    while ((split = buffer.indexOf("\0")) !== -1) {
      const frame = buffer.slice(0, split);
      buffer = buffer.slice(split + 1);
      try {
        const { id, result, sessionId } = JSON.parse(frame);
        pending.get(id)?.(result, sessionId);
      } catch {
        return close();
      }
    }
  });
  function call(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(finish, 2500);
      function finish(result, session) {
        clearTimeout(timer);
        pending.delete(id);
        if (result && sessionId === session) resolve(result);
        else reject(new Error("Desktop pipe unavailable"));
      }
      if (closed || !input.writable) return finish();
      pending.set(id, finish);
      input.write(JSON.stringify({ id, method, params, sessionId }) + "\0");
    });
  }
  return { close, call };
}

export function openDesktopPipe(child, port) {
  const { call, close } = channel(child.stdio[3], child.stdio[4]);
  let session;
  async function evaluate(expression, diagnostic = {}) {
    if (!session) {
      diagnostic.stage = "target_list_failed";
      const { targetInfos } = await call("Target.getTargets");
      const { targetId, failure } = pageSelection(targetInfos, port);
      diagnostic.stage = failure ?? "attach_failed";
      if (!targetId) throw new Error("Packaged window not found");
      const attached = await call("Target.attachToTarget", {
        targetId,
        flatten: true,
      });
      if (!attached.sessionId) throw new Error("Packaged window unavailable");
      session = attached.sessionId;
    }
    // The target can navigate after attachment. Recheck in the same JS task
    // as the action. Expressions are fixed test code, never workflow inputs.
    diagnostic.stage = "evaluation_failed";
    const response = await call(
      "Runtime.evaluate",
      {
        expression:
          "(window===top && location.origin===" +
          JSON.stringify("http://127.0.0.1:" + port) +
          " && " +
          appPath +
          ".test(location.pathname)) ? (" +
          expression +
          ") : null",
        returnByValue: true,
        awaitPromise: true,
      },
      session,
    );
    diagnostic.stage = "invalid_response";
    if (
      response.exceptionDetails ||
      typeof response.result?.value !== "boolean"
    )
      throw new Error("Invalid desktop response");
    return response.result.value;
  }
  async function stage() {
    const diagnostic = { stage: "probe_unavailable" };
    const inspect = (expression) => evaluate(expression, diagnostic);
    try {
      const card =
        "document.querySelector('[data-testid=startup-recovery-card]')";
      if (await inspect("!!" + card)) {
        for (const code of APP_LOAD_STALL_CODES) {
          if (
            await inspect(card + "?.dataset.stage===" + JSON.stringify(code))
          )
            return code;
        }
        return "unknown_card";
      }
      return (await inspect(
        "!!document.getElementById('root')?.childElementCount",
      ))
        ? "mounted"
        : "empty_root";
    } catch {
      return diagnostic.stage;
    }
  }
  return { evaluate, close, stage };
}
