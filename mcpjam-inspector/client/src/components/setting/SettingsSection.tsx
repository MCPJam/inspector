import { ReactNode } from "react";

interface SettingsSectionProps {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}

export function SettingsSection({
  title,
  action,
  children,
}: SettingsSectionProps) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium text-muted-foreground">{title}</h2>
        {action}
      </div>
      <div className="space-y-1">{children}</div>
    </div>
  );
}
