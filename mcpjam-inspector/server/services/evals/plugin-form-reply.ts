import {
  pluginFormEnumValues,
  pluginFormOptions,
  pluginFormResources,
  validatePluginFormContent,
  type PluginFormPlan,
} from "../../../shared/plugin-extensions/form-plan.js";

/**
 * A saved reply that can't answer an OpenAI form is never sent: the server
 * would refuse it, and the failure would read as the server's. The iteration
 * fails with this error instead, which says which field to change.
 */
export class SavedReplyRefusedError extends Error {
  override readonly name = "SavedReplyRefusedError";
}

function quoted(message: string) {
  const text = message.trim() || "this question";
  return `"${text.length > 120 ? `${text.slice(0, 117)}...` : text}"`;
}

/**
 * Why `reply` can't answer the OpenAI form `plan` (absent when this client
 * can't show the form), or undefined when it can. Declining and cancelling
 * always can.
 */
export function pluginFormReplyRefusal(
  question: { message: string; plan?: PluginFormPlan },
  reply: { action: string; content?: Record<string, unknown> },
): string | undefined {
  if (reply.action !== "accept") return;
  const subject = `The saved reply for ${quoted(question.message)}`;
  const { plan } = question;
  if (!plan)
    return `${subject} accepts a form MCPJam can't fill in, such as one that asks for uploaded files. Change the reply to decline or cancel.`;
  const content = reply.content ?? {};
  const checked = validatePluginFormContent(plan, content);
  if (checked.valid) return;
  const fix = "Change the reply and run the case again.";
  const unknown = Object.keys(content).find(
    (name) => !plan.fields.some((field) => field.name === name),
  );
  if (unknown) return `${subject} sets ${unknown}, which the form doesn't have. ${fix}`;
  const name = Object.keys(checked.errors)[0];
  const field = plan.fields.find((candidate) => candidate.name === name);
  if (!name || !field) return `${subject} doesn't fit the form. ${fix}`;
  if (!Object.hasOwn(content, name))
    return `${subject} leaves out ${name}, which the form requires. ${fix}`;
  const offered =
    (pluginFormResources(field.field)?.options.length ?? 0) +
      pluginFormOptions(field.field).length +
      pluginFormEnumValues(field.field).length >
    0;
  return `${subject} sets ${name} to a value the form doesn't ${offered ? "offer" : "accept"}. ${fix}`;
}
