// Saved configs still carry these style IDs. Never seed a new client from them.
export function retiredTemplateError(id: unknown): string | undefined {
  if (id !== "chatgpt-work" && id !== "chatgpt-work-desktop") return;
  const replacement = id === "chatgpt-work" ? "chatgpt" : "chatgpt-desktop";
  return `ChatGPT Work is only available on existing clients. Choose "${replacement}" instead.`;
}
