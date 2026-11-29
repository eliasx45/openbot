import {
  CHAT_MERMAID_FONT_FAMILY,
  MERMAID_MESSAGE_LIMIT,
  MERMAID_SVG_LIMIT,
  type MermaidColorScheme,
  type MermaidRenderResult,
} from "@openbot/contracts/chat-preview";
import { quoteFlowchartLabels } from "./mermaid-label-repair";

export type MermaidApi = typeof import("mermaid")["default"];

export type MermaidSvgRenderer = (source: string, scheme: MermaidColorScheme) => Promise<MermaidRenderResult>;

function initializeMermaid(api: MermaidApi, scheme: MermaidColorScheme): void {
  api.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: scheme === "light" ? "neutral" : "dark",
    themeVariables: { dropShadow: "none" },
    fontFamily: CHAT_MERMAID_FONT_FAMILY,
    htmlLabels: false,
    suppressErrorRendering: true,
  });
}

export function createMermaidSvgRenderer(api: MermaidApi, idPrefix = "openbot-mermaid"): MermaidSvgRenderer {
  let initialized: MermaidColorScheme | undefined;
  let count = 0;
  const ready = (svg: string): MermaidRenderResult =>
    svg.length > MERMAID_SVG_LIMIT ? { status: "timeout" } : { status: "ready", svg };
  return async (source, scheme) => {
    if (initialized !== scheme) {
      initializeMermaid(api, scheme);
      initialized = scheme;
    }
    count += 1;
    const id = `${idPrefix}-${count}`;
    try {
      return ready((await api.render(id, source)).svg);
    } catch (error) {
      const repaired = quoteFlowchartLabels(source);
      if (repaired !== undefined) {
        const retried = await api.render(`${id}-quoted`, repaired).then(
          ({ svg }) => svg,
          () => undefined,
        );
        if (retried !== undefined) return ready(retried);
      }
      return { status: "invalid", message: mermaidErrorMessage(error) };
    }
  };
}

function mermaidErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return message.trim().split("\n").slice(0, 6).join("\n").slice(0, MERMAID_MESSAGE_LIMIT);
}
