/**
 * The web client runtime's place in the server: the account routes, and the
 * environment each turn builds its account, connectors and browser from.
 * Both server entries (`index.ts`, `app.ts`) call this one function.
 *
 * Hosted, the environment is the backend's accounts and the hosted browser,
 * and recovery pauses a signed-out run on the backend's reconnect request.
 * A local Inspector always gets one, and each turn asks whether
 * `web-clients-enabled` is on for the member who sent it (see
 * `local-web-client-environment.ts`). The desktop app gets none: its packaged
 * build can't load Playwright, so it keeps refusing as a server without web
 * clients.
 */
import type { Hono } from "hono";
import { createDefaultWebAccountRoutes } from "./account-routes-default.js";
import { hostedDesk } from "./lease-service.js";
import { serviceCalls } from "./hold-service.js";
import { webClientService } from "./backend-connector-resolver.js";
import { createHostedWebClientEnvironmentFactory } from "./hosted-web-client-runtime.js";
import { createLocalWebClientEnvironmentFactory } from "./local-web-client-environment.js";
import { createHostedWebRecovery } from "./recovery/hosted-recovery.js";
import { setWebRecovery } from "./recovery/turn-recovery.js";
import {
  setWebClientEnvironment,
  webClientTurnsRunHosted,
} from "./web-client-environment.js";

export function mountWebClientRuntime(
  app: Hono,
  options: { hosted: boolean } = { hosted: webClientTurnsRunHosted() },
): void {
  app.route("/api/web-clients", createDefaultWebAccountRoutes());
  if (options.hosted) {
    const service = webClientService();
    setWebClientEnvironment(createHostedWebClientEnvironmentFactory({
      service,
      frontDesk: (client, projectId, actor) =>
        hostedDesk(client, projectId, actor, (owner) =>
          serviceCalls(client, owner),
        ),
    }));
    setWebRecovery(service ? createHostedWebRecovery(service) : undefined);
    return;
  }
  // The desktop app runs the same local environment: it ships Playwright and
  // installs Chromium from the pane (electron-chromium-install.ts).
  setWebClientEnvironment(createLocalWebClientEnvironmentFactory());
}
