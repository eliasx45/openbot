import { describe, expect, it } from "vitest";
import { claudePromptCacheEnvironment } from "./fork-claude-prompt-cache";

describe("claudePromptCacheEnvironment", () => {
  it("keeps the subagent prompt cache for 1 hour under the provider default", () => {
    expect(claudePromptCacheEnvironment("5m")).toEqual({ CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: "1h" });
  });

  it("keeps the 1 hour switch and the subagent cache time when the user picks 1 hour", () => {
    expect(claudePromptCacheEnvironment("1h")).toEqual({
      ENABLE_PROMPT_CACHING_1H: "1",
      CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: "1h",
    });
  });

  it("never forces the main conversation's cache time", () => {
    for (const ttl of ["5m", "1h"] as const) {
      const environment = claudePromptCacheEnvironment(ttl);
      expect(environment).not.toHaveProperty("CLAUDE_CODE_PROMPT_CACHE_TTL");
      expect(environment).not.toHaveProperty("FORCE_PROMPT_CACHING_5M");
    }
  });
});
