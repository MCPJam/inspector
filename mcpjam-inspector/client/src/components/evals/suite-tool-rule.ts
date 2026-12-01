import {
  canonicalDigest,
  inputAnswerResult,
  matchInputAnswer,
  type InputAnswer,
} from "@mcpjam/sdk/contract";
import {
  CspSafeDialectAwareJsonSchemaValidator,
  validateEmbeddedClientRequest,
} from "@mcpjam/sdk/browser";

function jsonObject(text: string, label: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`Enter a JSON object for ${label}.`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`Enter a JSON object for ${label}.`);
  if (JSON.stringify(value).includes("{{secret:"))
    throw new Error("Use nonsecret test data for an approved rule.");
  return Object.fromEntries(Object.entries(value));
}

export function approvedRuleDigests(
  argumentsText: string,
  form?: {
    tool: string;
    server: string;
    message: string;
    schemaText: string;
    replyText: string;
    answers: readonly InputAnswer[];
  },
) {
  const args = jsonObject(argumentsText, "the tool arguments");
  if (new TextEncoder().encode(JSON.stringify(args)).byteLength > 8192)
    throw new Error("Keep tool arguments within 8 KiB.");
  const argumentsDigest = canonicalDigest(args);
  if (!form) return { argumentsDigest };
  const requestedSchema = jsonObject(form.schemaText, "the form schema");
  const { message } = form;
  if (
    !message.trim() ||
    message.length > 8192 ||
    !validateEmbeddedClientRequest("elicitation/create", {
      mode: "form",
      message,
      requestedSchema,
    }).ok
  )
    throw new Error(
      "Enter the server’s exact question and a valid MCP form schema.",
    );
  const match = matchInputAnswer(form.answers, form);
  if (!match)
    throw new Error(
      "Choose a case with a saved reply matching this server, tool and question.",
    );
  const response = jsonObject(form.replyText, "the expected form reply");
  const saved = inputAnswerResult(match.answer);
  if (canonicalDigest(saved) !== canonicalDigest(response))
    throw new Error(
      "The expected reply must match the case’s first matching saved reply.",
    );
  if (saved.action === "accept") {
    const validator = new CspSafeDialectAwareJsonSchemaValidator({
      onUnknownDialect() {
        throw new Error("Choose a supported JSON Schema dialect.");
      },
    });
    if (!validator.getValidator(requestedSchema)(saved.content ?? {}).valid)
      throw new Error(
        "The saved reply does not match the form schema. Check the case and schema.",
      );
  }
  return {
    argumentsDigest,
    formFixtureDigest: canonicalDigest({ message, requestedSchema, response }),
  };
}
