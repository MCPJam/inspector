import { readFileSync } from "node:fs";
import { usageError } from "./output.js";

/** JSON from an inline flag or a file (`-` is stdin), or a usage error naming the flag. */
export function readJsonFlag(flag: string, inline?: string, file?: string): unknown {
  if (inline !== undefined && file !== undefined) {
    throw usageError(`Pass only one of ${flag} and ${flag}-file.`);
  }
  let text = inline;
  if (text === undefined) {
    try {
      text = readFileSync(file === "-" ? 0 : (file as string), "utf8");
    } catch (error) {
      throw usageError(`Could not read ${file} for ${flag}-file. Check the path and that you can read the file.`, {
        source: error instanceof Error ? error.message : String(error),
      });
    }
  }
  try {
    return JSON.parse(text);
  } catch {
    throw usageError(`${flag} is not JSON. Pass valid JSON.`);
  }
}
