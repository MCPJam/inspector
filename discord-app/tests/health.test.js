import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { Client, Status } from "discord.js";
import {
	createRailwayHealthServer,
	isDiscordGatewayReady,
} from "../health-server.js";

test("Railway healthcheck follows Discord shard readiness through disconnect", async (t) => {
	const client = new Client({ intents: [] });
	client.ws.status = Status.Ready;
	const shard = { status: Status.Connecting };
	client.ws.shards.set(0, shard);
	const server = createRailwayHealthServer(() => isDiscordGatewayReady(client));
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => new Promise((resolve) => server.close(resolve)));

	const address = server.address();
	const url = `http://127.0.0.1:${address.port}`;
	const starting = await fetch(`${url}/health`);
	assert.equal(starting.status, 503);
	assert.equal(await starting.text(), "starting");

	const missing = await fetch(`${url}/other`);
	assert.equal(missing.status, 404);

	shard.status = Status.Ready;
	const healthy = await fetch(`${url}/health`);
	assert.equal(healthy.status, 200);
	assert.equal(await healthy.text(), "ok");

	shard.status = Status.Connecting;
	assert.equal(client.isReady(), true);
	const reconnecting = await fetch(`${url}/health`);
	assert.equal(reconnecting.status, 503);
	assert.equal(await reconnecting.text(), "starting");

	shard.status = Status.Disconnected;
	const disconnected = await fetch(`${url}/health`);
	assert.equal(disconnected.status, 503);
	assert.equal(await disconnected.text(), "starting");
});
