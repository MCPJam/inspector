// @ts-nocheck
import { plainText } from "@mcpjam/surface-core";
import { escapeMarkdown } from "discord.js";

function discordText(content) {
	return (content?.parts || [])
		.map((part) => {
			if (typeof part === "string") return part;
			if (part?.mention) return `<@${part.mention}>`;
			if (part?.link)
				return `[${part.link.label || part.link.url}](${part.link.url})`;
			if (part?.code) return `\`${String(part.code).replace(/`/g, "\\`")}\``;
			return "";
		})
		.join("");
}

/** Render structured content without letting core depend on Discord markup. */
export function renderDiscord(content, { components = [] } = {}) {
	const text = content?.parts ? discordText(content) : plainText(content);
	const body = text.replace(
		/@everyone|@here|<@&\d+>/g,
		(match) => `\\${match}`,
	);
	return {
		content: body,
		components,
		allowedMentions: {
			parse: [],
			users: (content?.parts || [])
				.filter((part) => part && typeof part === "object" && "mention" in part)
				.map((part) => part.mention),
		},
	};
}

/** Discord's hard 2,000-character message limit. */
export function chunkDiscordText(text, maxLength = 2_000) {
	const chunks = [];
	for (let offset = 0; offset < text.length; offset += maxLength)
		chunks.push(text.slice(offset, offset + maxLength));
	return chunks.length ? chunks : [""];
}

export function renderDiscordChunks(content, options = {}) {
	const rendered = renderDiscord(content, options);
	const chunks = chunkDiscordText(rendered.content).map((text) => ({
		content: text,
		allowedMentions: rendered.allowedMentions,
		components: [],
	}));
	const last = chunks.at(-1);
	if (options.components) {
		last.components = options.components;
		return chunks;
	}

	// Identical button labels can refer to different accounts. Keep each
	// description and its button together, even across the message limit.
	for (const proposal of (content?.proposedActions || []).slice(0, 5)) {
		const text = proposal.description || "";
		const description = renderDiscord({
			parts: [escapeMarkdown(text).replaceAll("[", "\\[")],
		});
		const combined = [last.content, description.content]
			.filter(Boolean)
			.join("\n\n");
		if (
			last === chunks.at(-1) &&
			!last.components.length &&
			combined.length <= 2000
		) {
			last.content = combined;
		} else {
			for (const text of chunkDiscordText(description.content)) {
				chunks.push({ ...description, content: text });
			}
		}
		const button = {
			type: 2,
			style: 1,
			label: String(proposal.buttonLabel || "Approve").slice(0, 80),
			custom_id: String(proposal.actionId).slice(0, 100),
		};
		chunks.at(-1).components = [{ type: 1, components: [button] }];
	}
	return chunks;
}
