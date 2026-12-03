import { JsonEditor } from "@/components/ui/json-editor";
import { CopyableCodeBlock } from "./copyable-code-block";

type FormattedValueProps =
  | { kind: "json"; value: unknown; className?: string }
  | {
      kind: "text";
      value: string;
      copyLabel: string;
      className?: string;
      codeClassName?: string;
      preClassName?: string;
      maxHeight?: string;
    };

export function FormattedValue(props: FormattedValueProps) {
  if (props.kind === "text") {
    return (
      <CopyableCodeBlock
        code={props.value}
        copyLabel={props.copyLabel}
        className={props.className}
        codeClassName={props.codeClassName}
        preClassName={props.preClassName}
        maxHeight={props.maxHeight}
      />
    );
  }

  return (
    <JsonEditor
      value={props.value}
      readOnly
      showModeToggle={false}
      showLineNumbers={false}
      height="auto"
      className={props.className}
    />
  );
}
