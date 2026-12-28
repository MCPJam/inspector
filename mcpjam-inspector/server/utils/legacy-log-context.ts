import { AsyncLocalStorage } from "node:async_hooks";

// Legacy log calls have no Hono context. Retain only the registered pattern,
// method and server-generated ID for the lifetime of the request's async work.
export const legacyLogContext = new AsyncLocalStorage<{
  route: string;
  method: string;
  requestId: string;
}>();
