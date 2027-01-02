import { Input } from "@mcpjam/design-system/input";

/** A different protocol revision may list additional tool names. */
export function ConformanceToolNameInput({ id, tools, value, onChange }: {
  id: string;
  tools: readonly { name: string }[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <>
      <Input
        id={id}
        list={id + "-tools"}
        placeholder="Enter tool name"
        aria-describedby={id + "-hint"}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <datalist id={id + "-tools"}>
        {tools.map((tool) => <option key={tool.name} value={tool.name} />)}
      </datalist>
    </>
  );
}
