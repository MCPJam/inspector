import { createContext, useContext } from "react";
import { Button } from "@mcpjam/design-system/button";
import { PreflightNotice } from "./preflight-notice";

type EvalIterationLimit = {
  reason: string;
  open: () => void;
};

export const EvalIterationLimitContext =
  createContext<EvalIterationLimit | null>(null);

export function EvalIterationLimitNotice({
  limit,
  onOpen = limit.open,
  className,
}: {
  limit: EvalIterationLimit;
  onOpen?: () => void;
  className?: string;
}) {
  return (
    <PreflightNotice
      className={className}
      action={
        <Button type="button" variant="outline" size="sm" onClick={onOpen}>
          See upgrade options
        </Button>
      }
    >
      <p role="status">{limit.reason}</p>
    </PreflightNotice>
  );
}

export function RunDisabledNotice({
  reason,
  onClose,
}: {
  reason: string;
  onClose: (options: { preserveDraft: boolean }) => void;
}) {
  const limit = useContext(EvalIterationLimitContext);
  if (limit?.reason !== reason) {
    return <p role="alert" className="text-xs text-destructive">{reason}</p>;
  }
  return (
    <EvalIterationLimitNotice
      limit={limit}
      onOpen={() => {
        onClose({ preserveDraft: true });
        limit.open();
      }}
    />
  );
}
