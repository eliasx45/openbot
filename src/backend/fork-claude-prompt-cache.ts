import type { PromptCacheTtl } from "@openbot/contracts/ipc";

export function claudePromptCacheEnvironment(ttl: PromptCacheTtl): Readonly<Record<string, string>> {
  return {
    ...(ttl === "1h" ? { ENABLE_PROMPT_CACHING_1H: "1" } : {}),
    CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: "1h",
  };
}
