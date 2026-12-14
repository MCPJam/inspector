import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mcpjam/design-system/tooltip";
import {
  limitRows,
  measurement,
  variants,
  visibilityRows,
} from "./tool-result-evidence";

type Client = { id: string; name: string };

export function ToolResultEvidence({ clients }: { clients: Client[] }) {
  const columns = clients.flatMap(({ id, name }) =>
    variants(id).map((item) => ({
      name: item?.mode ? name + " · " + item.mode : name,
      item,
    })),
  );
  if (!columns.length) return null;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <caption className="pb-3 text-left text-muted-foreground">
          Measured client behavior for successful text tools. Hover or focus a
          value for evidence. Missing follow-up codes cannot prove filtering.
          Estimates use four ASCII bytes per token.
        </caption>
        <thead>
          <tr>
            <th scope="col" className="p-2">
              Tool results
            </th>
            {columns.map(({ name }) => (
              <th key={name} scope="col" className="min-w-32 p-2">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        {[visibilityRows, limitRows].map((group) => (
          <tbody key={group[0]}>
            <tr>
              <th
                scope="rowgroup"
                colSpan={columns.length + 1}
                className="bg-muted p-2"
              >
                {group === visibilityRows
                  ? "Model visibility"
                  : "Output limits"}
              </th>
            </tr>
            {group.map((row) => (
              <tr key={row} className="border-b">
                <th scope="row" className="min-w-32 p-2 font-medium">
                  {row}
                </th>
                {columns.map(({ item, name }) => {
                  const { value, detail } = measurement(row, item);
                  return (
                    <td key={name} className="p-2">
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            className="text-left underline decoration-dotted underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring"
                            aria-label={name + " · " + row + " · " + value}
                          >
                            {value}
                          </button>
                        </TooltipTrigger>
                        <TooltipContent variant="muted" className="max-w-xs">
                          {detail}
                        </TooltipContent>
                      </Tooltip>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}
