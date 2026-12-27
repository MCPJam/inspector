/** @param {() => boolean} isReady */
export function createRailwayHealthRoute(isReady) {
  /** @type {import('@slack/bolt').CustomRoute} */
  const route = {
    path: '/health',
    method: 'GET',
    handler(_request, response) {
      const ready = isReady();
      response.writeHead(ready ? 200 : 503, { 'content-type': 'text/plain; charset=utf-8' });
      response.end(ready ? 'ok' : 'starting');
    },
  };
  return route;
}
