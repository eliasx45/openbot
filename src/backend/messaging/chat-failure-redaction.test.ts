import { TRANSLATED_LOCALES } from "@openbot/i18n/locale";
import { sourceText } from "@openbot/i18n/source";
import { localizeSourceText } from "@openbot/i18n/source-languages";
import { describe, expect, it } from "vitest";
import { chatFailureReason } from "./messaging-types";
import { isOtherOpenBotPost } from "./whatsapp/whatsapp-loop-guard";

const stalled = sourceText("status.messaging.stalled");
const turnStalled = (provider: string) => sourceText("error.agent.turnStalled", { provider });
const unreachable = (provider: string) => sourceText("error.agent.endpointUnreachable", { provider });
const stepStalled = (detail: string) => sourceText("error.agent.stepStalled", { detail });

describe("chatFailureReason for a stalled turn", () => {
  it("posts the stall reason that names the model", () => {
    expect(chatFailureReason(turnStalled("My Lab"))).toBe(turnStalled("My Lab"));
    expect(chatFailureReason(turnStalled("Claude"))).toBe(turnStalled("Claude"));
    expect(chatFailureReason(unreachable("My Lab"))).toBe(unreachable("My Lab"));
  });

  it("posts the fixed stall text when the model name is a path or holds a secret", () => {
    for (const provider of [
      "/Users/ana/models/local",
      "C:\\models\\local",
      "~/models",
      "lab sk-ant-api03-abcdefghijkl",
    ]) {
      expect(chatFailureReason(turnStalled(provider))).toBe(stalled);
      expect(chatFailureReason(unreachable(provider))).toBe(stalled);
    }
  });

  it("never posts the step of a stalled turn", () => {
    expect(chatFailureReason(stepStalled("Read /Users/ana/OpenBot/Agents/agent-1/AGENTS.md"))).toBe(stalled);
  });

  it("keeps the provider's own text out of the chat", () => {
    expect(chatFailureReason("Claude Code failed: /home/ana/.claude/settings.json is not valid.")).toBeNull();
    expect(chatFailureReason(`${turnStalled("My Lab")} /home/ana`)).toBeNull();
    expect(chatFailureReason(stalled)).toBeNull();
  });
});

describe("chatFailureReason for a Claude folder failure", () => {
  it("posts the sign-in reason and keeps the folder path out of the chat", () => {
    const signInExpired = sourceText("error.provider.signInExpired", { provider: "Claude" });
    for (const path of ["~/.claude", "/Volumes/Ana/claude", "C:\\Users\\ana\\.claude"]) {
      expect(chatFailureReason(sourceText("error.provider.claudeFolderUnavailable", { path }))).toBe(signInExpired);
      expect(chatFailureReason(sourceText("error.provider.claudeFolderReadOnly", { path }))).toBe(signInExpired);
    }
  });
});

describe("isOtherOpenBotPost for a stall post", () => {
  it("finds the stall posts of another OpenBot on the same number", () => {
    expect(isOtherOpenBotPost(turnStalled("My Lab"))).toBe(true);
    expect(isOtherOpenBotPost(unreachable("My Lab"))).toBe(true);
    expect(isOtherOpenBotPost(stalled)).toBe(true);
  });

  it("keeps a person's own message about a stall as a request", () => {
    expect(isOtherOpenBotPost("My Lab stopped responding again, can you check?")).toBe(false);
  });
});

describe("the free OpenCode limit with a reset time", () => {
  const minutes = (count: number) => sourceText("error.provider.opencodeFreeLimitResetMinutes", { count });
  const hours = (count: number) => sourceText("error.provider.opencodeFreeLimitResetHours", { count });

  it("posts the reset time, and no text that a provider adds", () => {
    for (const text of [minutes(1), minutes(40), hours(2), hours(168)]) {
      expect(chatFailureReason(text)).toBe(text);
      expect(chatFailureReason(`${text} /home/ana`)).toBeNull();
    }
  });

  it("finds the post of another OpenBot in each language", () => {
    for (const locale of TRANSLATED_LOCALES)
      for (const text of [minutes(1), minutes(2), minutes(5), minutes(21), minutes(40), hours(2), hours(3), hours(100)])
        expect(isOtherOpenBotPost(localizeSourceText(text, locale)), `${locale}: ${text}`).toBe(true);
  });
});
