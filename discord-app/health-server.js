import { createServer } from "node:http";
import { Status } from "discord.js";

/** @param {() => boolean} isReady */
export function createRailwayHealthServer(isReady) {
	return createServer((request, response) => {
		if (request.method !== "GET" || request.url !== "/health") {
			response.writeHead(404).end();
			return;
		}

		const ready = isReady();
		response.writeHead(ready ? 200 : 503, {
			"content-type": "text/plain; charset=utf-8",
		});
		response.end(ready ? "ok" : "starting");
	});
}

/** @param {import('discord.js').Client} client */
export function isDiscordGatewayReady(client) {
	return (
		client.isReady() &&
		[...client.ws.shards.values()].every(
			(shard) => shard.status === Status.Ready,
		)
	);
}
