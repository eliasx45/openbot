import type { MermaidRenderRequest, MermaidRenderResult } from "@openbot/contracts/chat-preview";
import { createMermaidSvgRenderer } from "@openbot/ui/features/conversation/mermaid-render-core";
import mermaid from "mermaid";

const render = createMermaidSvgRenderer(mermaid);

Object.assign(globalThis, {
  openbotRenderMermaid: (request: MermaidRenderRequest): Promise<MermaidRenderResult> =>
    render(request.source, request.scheme),
  openbotMermaidReady: true,
});
