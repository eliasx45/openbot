import {
  decodeMermaidRenderResult,
  MERMAID_SOURCE_LIMIT,
  MERMAID_SVG_LIMIT,
  parseMermaidRenderRequest,
} from "@openbot/contracts/chat-preview";
import { describe, expect, it } from "vitest";

describe("diagram render payloads", () => {
  it("lets main take only a diagram source of bounded size and a known color scheme", () => {
    expect(parseMermaidRenderRequest({ source: "graph TD; A-->B", scheme: "dark" })).toEqual({
      source: "graph TD; A-->B",
      scheme: "dark",
    });
    expect(() => parseMermaidRenderRequest({ source: "", scheme: "dark" })).toThrow();
    expect(() =>
      parseMermaidRenderRequest({ source: "x".repeat(MERMAID_SOURCE_LIMIT + 1), scheme: "light" }),
    ).toThrow();
    expect(() => parseMermaidRenderRequest({ source: "graph TD", scheme: "sepia" })).toThrow();
    expect(() => parseMermaidRenderRequest("graph TD")).toThrow();
  });

  it("lets the renderer take only the four known results, with bounded text", () => {
    expect(decodeMermaidRenderResult({ status: "ready", svg: "<svg/>" })).toEqual({ status: "ready", svg: "<svg/>" });
    expect(decodeMermaidRenderResult({ status: "timeout", svg: "<svg/>" })).toEqual({ status: "timeout" });
    expect(decodeMermaidRenderResult({ status: "unavailable" })).toEqual({ status: "unavailable" });
    expect(decodeMermaidRenderResult({ status: "invalid", message: "x".repeat(5_000) })).toEqual({
      status: "invalid",
      message: "x".repeat(2_000),
    });
    expect(() => decodeMermaidRenderResult({ status: "ready", svg: "x".repeat(MERMAID_SVG_LIMIT + 1) })).toThrow();
    expect(() => decodeMermaidRenderResult({ status: "ready" })).toThrow();
    expect(() => decodeMermaidRenderResult({ status: "done" })).toThrow();
    expect(() => decodeMermaidRenderResult(null)).toThrow();
  });
});
