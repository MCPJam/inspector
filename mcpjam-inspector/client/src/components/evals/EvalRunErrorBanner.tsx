import { create } from "zustand";
import { ErrorCard } from "@/components/ui/error-card";

export interface EvalRunErrorState {
  error: { title: string; message: string } | null;
  reportError: (title: string, message: string) => void;
  clearError: () => void;
}

export const useEvalRunErrorStore = create<EvalRunErrorState>((set) => ({
  error: null,
  reportError: (title, message) => set({ error: { title, message } }),
  clearError: () => set({ error: null }),
}));

export function reportEvalRunError(title: string, message: string): void {
  useEvalRunErrorStore.getState().reportError(title, message);
}

export function clearEvalRunError(): void {
  useEvalRunErrorStore.getState().clearError();
}

export function EvalRunErrorBanner({ className }: { className?: string }) {
  const error = useEvalRunErrorStore((state) => state.error);
  const clearError = useEvalRunErrorStore((state) => state.clearError);
  if (!error) return null;
  return (
    <div className={className ?? "px-4 pt-3"} data-testid="eval-run-error-banner">
      <ErrorCard
        title={error.title}
        error={error.message}
        density="card"
        onDismiss={clearError}
      />
    </div>
  );
}
