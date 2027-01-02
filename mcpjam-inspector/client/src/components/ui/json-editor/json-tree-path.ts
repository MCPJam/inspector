export function jsonChildPath(parent: string, key: string): string {
  return key.includes(".") || key.includes("[") || key === ""
    ? `${parent}[${JSON.stringify(key)}]`
    : `${parent}.${key}`;
}
