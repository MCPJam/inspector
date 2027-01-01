import { useEffect, useMemo, useRef } from "react";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { PluginFormOperation } from "@/shared/plugin-form-services";
import {
  definePageStore,
  usePageStore,
  usePageStoreApi,
} from "@/components/client-workspace/page-stores";

/**
 * Where extension forms meet the composer.
 *
 * Form owners (the legacy owned-form host and the hosted MRTR rail) register
 * each pending request against the plugin workspace of the chat it belongs to.
 * A composer for that workspace registers a slot element. The earliest
 * registered request for a workspace is the active one: its owner portals the
 * form card into the slot, every later request waits its turn, and the
 * composer hides itself (keeping its draft) while any request is pending.
 *
 * Workspaces are per chat, so switching chats leaves a request pending on its
 * own chat and shows it again on return. Each page keeps its own forms,
 * slots and unfinished answers.
 */
export interface ComposerFormEntry {
  operation?: PluginFormOperation;
  id: string;
  workspaceId: string;
  serverName: string;
  /** Arrival order across every form source. */
  order: number;
}

interface ComposerSlot {
  workspaceId: string;
  element: HTMLElement;
  seq: number;
}

/**
 * Unfinished answers, kept per request while its card is not shown (another
 * chat is selected, or the composer remounted). A pending form stays with its
 * chat, and so does what was typed into it. Not reactive: a card reads its
 * draft once when it mounts.
 */
export interface ComposerFormDraft {
  /** The request's compiled schema, so a draft never meets another form. */
  schema: string;
  values: Record<string, unknown>;
  step: number;
  skipped: readonly string[];
}
const DRAFT_LIMIT = 64;

export interface ComposerFormState {
  forms: ComposerFormEntry[];
  slots: ComposerSlot[];
  registerForm: (input: {
    operation?: PluginFormOperation;
    id: string;
    workspaceId: string;
    serverName: string;
    cancel: () => unknown;
  }) => () => void;
  registerSlot: (workspaceId: string, element: HTMLElement) => () => void;
  /**
   * Closing a chat or ending its run cancels each of its pending forms once.
   * A request that is already being cancelled is never cancelled again.
   */
  cancelForms: (workspaceId: string) => void;
  readDraft: (id: string, schema: string) => ComposerFormDraft | undefined;
  writeDraft: (id: string, draft: ComposerFormDraft) => void;
  clearDraft: (id: string) => void;
}

/** One page's composer forms, for code that reads them outside render. */
export type ComposerForms = StoreApi<ComposerFormState>;

export const composerFormStore = definePageStore(
  "Composer forms",
  (): ComposerForms => {
    let sequence = 0;
    /** Arrival order survives StrictMode's unregister/register replay. */
    const arrival = new Map<string, number>();
    const cancels = new Map<string, () => unknown>();
    const cancelled = new Set<string>();
    const drafts = new Map<string, ComposerFormDraft>();

    function arrivalOrder(id: string) {
      let order = arrival.get(id);
      if (order === undefined) {
        order = ++sequence;
        arrival.set(id, order);
        // Bounded: only the most recent identities need a stable position.
        if (arrival.size > 1024) {
          const oldest = arrival.keys().next().value;
          if (oldest !== undefined) arrival.delete(oldest);
        }
      }
      return order;
    }

    return createStore<ComposerFormState>()((set, get) => ({
      forms: [],
      slots: [],
      registerForm: (input) => {
        const entry: ComposerFormEntry = {
          operation: input.operation,
          id: input.id,
          workspaceId: input.workspaceId,
          serverName: input.serverName,
          order: arrivalOrder(input.id),
        };
        cancels.set(input.id, input.cancel);
        set((state) => ({
          forms: [
            ...state.forms.filter((form) => form.id !== input.id),
            entry,
          ],
        }));
        return () => {
          if (cancels.get(input.id) === input.cancel) cancels.delete(input.id);
          set((state) =>
            state.forms.some((form) => form === entry)
              ? { forms: state.forms.filter((form) => form !== entry) }
              : state,
          );
        };
      },
      registerSlot: (workspaceId, element) => {
        const slot = { workspaceId, element, seq: ++sequence };
        set((state) => ({ slots: [...state.slots, slot] }));
        return () =>
          set((state) => ({
            slots: state.slots.filter((value) => value !== slot),
          }));
      },
      cancelForms: (workspaceId) => {
        for (const form of get().forms) {
          if (form.workspaceId !== workspaceId || cancelled.has(form.id))
            continue;
          cancelled.add(form.id);
          try {
            void Promise.resolve(cancels.get(form.id)?.()).catch(() => {});
          } catch {
            // The owner keeps its own retry path; cancellation is best effort here.
          }
        }
      },
      readDraft: (id, schema) => {
        const draft = drafts.get(id);
        return draft?.schema === schema ? draft : undefined;
      },
      writeDraft: (id, draft) => {
        drafts.delete(id);
        drafts.set(id, draft);
        // Bounded: only the most recent unfinished forms keep their answers.
        while (drafts.size > DRAFT_LIMIT) {
          const oldest = drafts.keys().next().value;
          if (oldest === undefined) break;
          drafts.delete(oldest);
        }
      },
      clearDraft: (id) => {
        drafts.delete(id);
      },
    }));
  },
);

/** Selects from this page's composer forms. */
export function useComposerFormStore<T>(
  selector: (state: ComposerFormState) => T,
): T {
  return usePageStore(composerFormStore, selector);
}

/** This page's composer forms, for handlers and watchers outside render. */
export function useComposerFormsApi(): ComposerForms {
  return usePageStoreApi(composerFormStore);
}

export function sortedWorkspaceForms(
  forms: readonly ComposerFormEntry[],
  workspaceId: string | undefined,
) {
  return workspaceId
    ? forms
        .filter((form) => form.workspaceId === workspaceId)
        .sort((a, b) => a.order - b.order)
    : [];
}

/** Every pending form for a chat, in arrival order. */
export function useComposerForms(workspaceId: string | undefined) {
  const forms = useComposerFormStore((state) => state.forms);
  return useMemo(
    () => sortedWorkspaceForms(forms, workspaceId),
    [forms, workspaceId],
  );
}

/** The most recently mounted composer slot for a chat. */
export function useComposerSlot(workspaceId: string | undefined) {
  return useComposerFormStore((state) => {
    if (!workspaceId) return null;
    let latest: ComposerSlot | null = null;
    for (const slot of state.slots)
      if (
        slot.workspaceId === workspaceId &&
        (!latest || slot.seq > latest.seq)
      )
        latest = slot;
    return latest?.element ?? null;
  });
}

/** Register one pending request while it is live. */
export function useComposerFormRegistration(
  input: {
    operation?: PluginFormOperation;
    id: string;
    workspaceId: string | undefined;
    serverName: string;
    cancel: () => unknown;
  } | null,
) {
  const registerForm = useComposerFormStore((state) => state.registerForm);
  const cancel = useRef(input?.cancel);
  cancel.current = input?.cancel;
  const id = input?.id;
  const workspaceId = input?.workspaceId;
  const serverName = input?.serverName ?? "";
  const operation = input?.operation;
  useEffect(() => {
    if (!id || !workspaceId) return;
    return registerForm({
      id,
      workspaceId,
      serverName,
      operation,
      cancel: () => cancel.current?.(),
    });
  }, [registerForm, id, workspaceId, serverName, operation]);
  const forms = useComposerForms(workspaceId);
  return {
    /** First in line for its chat. */
    active: !!id && forms[0]?.id === id,
    /** True once the store knows about this request. */
    registered: !!id && forms.some((form) => form.id === id),
  };
}
