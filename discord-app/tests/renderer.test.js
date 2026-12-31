import assert from "node:assert/strict";
import test from "node:test";
import {
	chunkDiscordText,
	renderDiscord,
	renderDiscordChunks,
} from "../renderer.js";

test("Discord renderer restricts mentions", () => {
	const payload = renderDiscord({
		parts: [{ mention: "123" }, " hi @everyone"],
	});
	assert.deepEqual(payload.allowedMentions, { parse: [], users: ["123"] });
	assert.match(payload.content, /\\@everyone/);
});

test("Discord chunks at the platform limit", () =>
	assert.equal(
		chunkDiscordText("a".repeat(4001))
			.map((item) => item.length)
			.join(","),
		"2000,2000,1",
	));

test("Discord keeps each approval with its account even after a full reply", () => {
	const proposedActions = ["Support", "Sales"].map((account) => ({
		actionId: account,
		description: `Call search on mail using account ${account}`,
		buttonLabel: "Call the tool",
	}));
	const [reply, ...cards] = renderDiscordChunks({
		parts: ["a".repeat(1959)],
		proposedActions,
	});
	assert.deepEqual(reply.components, []);
	assert.equal(cards.length, 2);
	for (const [index, card] of cards.entries()) {
		assert.equal(card.content, proposedActions[index].description);
		const [button] = card.components[0].components;
		assert.equal(button.custom_id, proposedActions[index].actionId);
		assert.equal(button.label, "Call the tool");
	}
});

test("Discord includes the selection without enabling proposal mentions", () => {
	const [card] = renderDiscordChunks({
		parts: ["Ready."],
		proposedActions: [
			{ actionId: "a", description: "Call search using account Support @here" },
		],
	});
	assert.match(
		card.content,
		/Ready\.\n\nCall search using account Support \\@here/,
	);
	assert.deepEqual(card.allowedMentions, { parse: [], users: [] });
	assert.equal(card.components[0].components[0].custom_id, "a");
});

test("Discord approvals show the destination of masked links", () => {
	const [card] = renderDiscordChunks({
		proposedActions: [
			{
				actionId: "a",
				description:
					"Call [Info](https://a.example) [Approve](https://example.com)",
			},
		],
	});
	assert.equal(
		card.content,
		"Call \\[Info](https://a.example) \\[Approve](https://example.com)",
	);
});
