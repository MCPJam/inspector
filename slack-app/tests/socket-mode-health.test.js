import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { test } from 'node:test';

import { App, LogLevel } from '@slack/bolt';

import { createRailwayHealthRoute } from '../health-route.js';

async function getAvailablePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  await new Promise((resolve) => server.close(resolve));
  return address.port;
}

test('SocketModeReceiver serves its health route on installerOptions.port', async () => {
  const port = await getAvailablePort();
  let ready = false;
  let resolveSocketStart;
  const socketStart = new Promise((resolve) => {
    resolveSocketStart = resolve;
  });
  const app = new App({
    token: 'xoxb-test-token',
    botId: 'BTEST',
    botUserId: 'UTEST',
    appToken: 'xapp-test-token',
    socketMode: true,
    tokenVerificationEnabled: false,
    customRoutes: [createRailwayHealthRoute(() => ready)],
    installerOptions: { port },
    logLevel: LogLevel.ERROR,
  });
  const receiver = app.receiver;
  receiver.client.start = () => socketStart;
  let start;

  try {
    start = app.start();
    await once(receiver.httpServer, 'listening');
    const address = receiver.httpServer.address();
    assert.ok(address && typeof address === 'object');
    assert.equal(address.port, port);

    const starting = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(starting.status, 503);
    assert.equal(await starting.text(), 'starting');

    resolveSocketStart({});
    await start;
    ready = true;

    const healthy = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(healthy.status, 200);
    assert.equal(await healthy.text(), 'ok');
  } finally {
    resolveSocketStart({});
    if (start) await start;
    await app.stop();
  }
});
