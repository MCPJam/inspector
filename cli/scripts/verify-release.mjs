// Changesets invokes this from cli/ after the packed smoke test. Rebuilding
// here could silently publish different bytes from the ones that passed.
import { execFileSync } from "node:child_process";

const expected = process.env.MCPJAM_CLI_INTEGRITY;
if (!expected) throw new Error("Missing packed CLI smoke test integrity.");
const [packed] = JSON.parse(
  execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    encoding: "utf8",
  })
);
if (packed.integrity !== expected) {
  throw new Error("CLI contents changed after the packed smoke test.");
}
