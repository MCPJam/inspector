type Forward = (payload: { widgetId: string; text: string }) => Promise<void>;

/**
 * An App's `ui/message` follow-ups on their way to the harness, which waits
 * for every one before it reads a step's follow-ups. `binding` reads the
 * page's `__mcpjamHostFollowUp` when a follow-up comes.
 */
export function createFollowUpForwarding(binding: () => Forward | undefined) {
  const pending = new Set<Promise<void>>();
  const errors: unknown[] = [];
  return {
    forward(widgetId: string, text: string) {
      const forward = binding();
      if (!forward) {
        errors.push(new Error("Host follow-up binding unavailable"));
        return;
      }
      const receipt = Promise.resolve().then(() =>
        forward({ widgetId, text }),
      ).then(
        () => undefined,
        (error: unknown) => {
          errors.push(error);
        },
      );
      pending.add(receipt);
      void receipt.then(() => pending.delete(receipt));
    },
    async waitForPending(): Promise<void> {
      while (pending.size > 0) {
        await Promise.all([...pending]);
      }
      if (errors.length > 0) {
        throw errors.shift();
      }
    },
  };
}
