import { useCallback, useRef, useState } from "react";

const compareRunModelKey = (compareRunId: string, modelValue: string) =>
  `${compareRunId}\u0000${modelValue}`;
const compareRequestGenerationKey = (requestKey: string, generation: number) =>
  `${requestKey}\u0000${generation}`;

type CompareRunController = {
  generation: number;
  controller: AbortController;
};

export function useCompareRunRequestOwnership() {
  const [pendingGenerations, setPendingGenerations] = useState<
    Record<string, number>
  >({});
  const generationsRef = useRef<Record<string, number>>({});
  const controllersRef = useRef<Record<string, CompareRunController>>({});
  const stoppedGenerationsRef = useRef(new Set<string>());

  const begin = useCallback((compareRunId: string, modelValue: string) => {
    const requestKey = compareRunModelKey(compareRunId, modelValue);
    const previousController = controllersRef.current[requestKey]?.controller;
    const generation = (generationsRef.current[requestKey] ?? 0) + 1;
    generationsRef.current[requestKey] = generation;
    setPendingGenerations((previous) => ({
      ...previous,
      [requestKey]: generation,
    }));
    previousController?.abort();
    return { requestKey, generation };
  }, []);

  const createController = useCallback(
    (requestKey: string, generation: number) => {
      const controller = new AbortController();
      controllersRef.current[requestKey] = { controller, generation };
      return controller;
    },
    [],
  );

  const invalidate = useCallback(() => {
    for (const requestKey of Object.keys(controllersRef.current)) {
      generationsRef.current[requestKey] =
        (generationsRef.current[requestKey] ?? 0) + 1;
    }
  }, []);

  const isCurrent = useCallback(
    (requestKey: string, generation: number) =>
      generationsRef.current[requestKey] === generation,
    [],
  );

  const isPending = useCallback(
    (compareRunId: string, modelValue: string) =>
      pendingGenerations[compareRunModelKey(compareRunId, modelValue)] != null,
    [pendingGenerations],
  );

  const stop = useCallback(
    (compareRunId: string, modelValue: string) => {
      const requestKey = compareRunModelKey(compareRunId, modelValue);
      const generation = pendingGenerations[requestKey];
      const requestController = controllersRef.current[requestKey];
      if (
        generation == null ||
        !requestController ||
        requestController.generation !== generation
      ) {
        return;
      }
      stoppedGenerationsRef.current.add(
        compareRequestGenerationKey(requestKey, generation),
      );
      requestController.controller.abort();
    },
    [pendingGenerations],
  );

  const wasStopped = useCallback(
    (requestKey: string, generation: number) =>
      stoppedGenerationsRef.current.has(
        compareRequestGenerationKey(requestKey, generation),
      ),
    [],
  );

  const finish = useCallback(
    (requestKey: string, generation: number, controller: AbortController) => {
      if (controllersRef.current[requestKey]?.controller === controller) {
        delete controllersRef.current[requestKey];
      }
      setPendingGenerations((previous) => {
        if (previous[requestKey] !== generation) return previous;
        const next = { ...previous };
        delete next[requestKey];
        return next;
      });
    },
    [],
  );

  const clearStopped = useCallback((requestKey: string, generation: number) => {
    stoppedGenerationsRef.current.delete(
      compareRequestGenerationKey(requestKey, generation),
    );
  }, []);

  return {
    begin,
    clearStopped,
    createController,
    finish,
    invalidate,
    isCurrent,
    isPending,
    stop,
    wasStopped,
  };
}
