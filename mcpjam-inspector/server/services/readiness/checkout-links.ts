// Inspect the returned content in memory. Checkout URLs can contain signed
// session identifiers, so reports retain counts only.
export interface CheckoutLinkEvidence {
  inspectedResponses: number;
  responsesWithCandidate: number;
}

const MAX_ITEMS = 2048;
const MAX_TEXT_LENGTH = 16384;

function looksLikeCheckout(text: string): boolean {
  for (const [url] of text.matchAll(/https?:\/\/[^\s<>"'`\])}]+/gi)) {
    const parsed = URL.parse(url.replace(/[.,;:!?]+$/, ""));
    if (!parsed) continue;
    if (
      parsed.hostname === "checkout.stripe.com" ||
      parsed.hostname === "buy.stripe.com" ||
      /\/(?:checkout|subscribe|upgrade)(?:\/|$)/i.test(parsed.pathname)
    ) {
      return true;
    }
  }
  return false;
}

export function observeCheckoutLinks(
  evidence: CheckoutLinkEvidence,
  result: Record<string, unknown>,
): void {
  evidence.inspectedResponses++;
  const content: unknown[] = [result.structuredContent];
  if (Array.isArray(result.content)) {
    for (const block of result.content.slice(0, MAX_ITEMS - 1)) {
      if (!block || typeof block !== "object" || !("type" in block)) continue;
      if (block.type === "text" && "text" in block) {
        content.push(block.text);
      } else if (block.type === "resource_link" && "uri" in block) {
        content.push(block.uri);
      } else if (
        block.type === "resource" &&
        "resource" in block &&
        block.resource &&
        typeof block.resource === "object" &&
        "text" in block.resource
      ) {
        content.push(block.resource.text);
      }
    }
  }
  // Bound work independently of the maximum transport response size.
  for (let visited = 0; content.length && visited < MAX_ITEMS; visited++) {
    const item = content.pop();
    if (typeof item === "string" && looksLikeCheckout(item.slice(0, MAX_TEXT_LENGTH))) {
      evidence.responsesWithCandidate++;
      return;
    }
    if (item && typeof item === "object") {
      const remaining = MAX_ITEMS - visited - content.length - 1;
      if (remaining > 0) content.push(...Object.values(item).slice(0, remaining));
    }
  }
}
