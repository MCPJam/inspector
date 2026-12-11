export const COMMAND_MAP_PATH: string;
export function renderCommandMap(): Promise<string>;
export function withoutFeatureCache<T>(fn: () => Promise<T>): Promise<T>;
