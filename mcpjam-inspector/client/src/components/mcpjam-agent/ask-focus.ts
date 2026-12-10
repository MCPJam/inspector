/**
 * Ask turns inert while chat is open, so focus moves between it and the
 * panel explicitly instead of dropping to the page.
 */
const PANEL = '[data-slot="agent-side-panel"]';

export function isInAgentPanel(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(PANEL) !== null;
}

export function focusAgentPanel() {
  const panel = document.querySelector(PANEL);
  const target =
    panel?.querySelector<HTMLElement>("textarea:not(:disabled)") ??
    panel?.querySelector<HTMLElement>('[aria-label="Close MCPJam Agent"]');
  target?.focus();
}

// Describe shows its own Ask beside the case, so closing returns there first.
export function focusAskTrigger() {
  (
    document.querySelector<HTMLElement>('[data-slot="describe-ask"]') ??
    document.querySelector<HTMLElement>('[data-slot="ask-trigger-slot"] button')
  )?.focus();
}
