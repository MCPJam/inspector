import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRailwayHealthRoute } from '../health-route.js';

test('Railway health route waits until Slack is ready', () => {
  let ready = false;
  const route = createRailwayHealthRoute(() => ready);
  const response = () => ({
    writeHead(statusCode, headers) {
      this.statusCode = statusCode;
      this.headers = headers;
    },
    end(body) {
      this.body = body;
    },
  });

  assert.equal(route.path, '/health');
  assert.equal(route.method, 'GET');

  const starting = response();
  route.handler({}, starting);
  assert.equal(starting.statusCode, 503);
  assert.equal(starting.body, 'starting');

  ready = true;
  const healthy = response();
  route.handler({}, healthy);
  assert.equal(healthy.statusCode, 200);
  assert.equal(healthy.body, 'ok');
});
