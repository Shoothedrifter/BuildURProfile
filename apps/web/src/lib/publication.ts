import type { DesignConfig } from "../../../../packages/contracts/src/config";

/** Preserve rendered content while removing PDF extraction evidence from published artifacts. */
export function toPublishedConfig(config: DesignConfig): DesignConfig {
  const content = { ...config.content };
  delete content.sourceRefs;
  return { ...config, content };
}

/** Server cleaning and resume projection can reorder object keys without changing the work. */
export function publicationSnapshot(config: DesignConfig | null): string {
  return JSON.stringify(config, (_key, value: unknown) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0))
    : value);
}
