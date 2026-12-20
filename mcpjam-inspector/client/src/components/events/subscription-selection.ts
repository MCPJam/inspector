import { useMemo, useState } from "react";

function read(key: string | null) {
  if (!key) return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function projectKey(
  actor: string | null,
  project: string | null,
  hosted: boolean,
) {
  return actor && project
    ? `mcp-events-selection:${JSON.stringify([actor, project, hosted])}`
    : null;
}

export function lastEventsServer(
  actor: string | null,
  project: string | null,
  hosted: boolean,
) {
  return read(projectKey(actor, project, hosted));
}

export function useSubscriptionSelection(
  actor: string | null,
  project: string | null,
  server: string | null,
  hosted: boolean,
  serverName?: string,
) {
  const scope = projectKey(actor, project, hosted);
  const key = scope && server ? `${scope}:${server}` : null;
  // Only a visit ending on Subscriptions should reopen its details.
  const savedId = useMemo(
    () => (read(scope) === serverName ? read(key) : null),
    [scope, serverName, key],
  );
  const [choice, setChoice] = useState<{
    server: string | null;
    id: string;
  } | null>(null);

  function remember(id: string | null) {
    if (!scope) return;
    try {
      if (!id) {
        localStorage.removeItem(scope);
        return;
      }
      if (!key || !serverName) return;
      localStorage.setItem(key, id);
      localStorage.setItem(scope, serverName);
    } catch {
      // Storage may be disabled or full. The current selection still works.
      return;
    }
  }

  function select(id: string) {
    setChoice({ server, id });
    remember(id);
  }

  const selectedId = choice?.server === server ? choice.id : savedId;
  return [selectedId, select, remember] as const;
}
