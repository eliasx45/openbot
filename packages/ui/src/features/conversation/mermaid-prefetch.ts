import { chatPreviewKind, mermaidMayLoadRemoteContent } from "@openbot/contracts/chat-preview";
import { documentColorScheme } from "../../document-color-scheme";
import { messageContentBlocks } from "./DataTable";
import {
  cachedMermaidDiagram,
  MERMAID_PRIORITY,
  type MermaidTicket,
  mermaidDrawsOffThread,
  requestMermaidDiagram,
} from "./mermaid-diagram";

/**
 * Fork (docs/fork/FEATURES.md, "perf-scroll"): diagrams of the chat rows just outside the view are drawn before
 * the rows are. A row is drawn only as it reaches the view, and its diagram was asked for only then: scrolling up
 * through a long chat showed each diagram as a "Drawing…" box of a guessed height for 100-400 ms, and the row
 * changed height (the view jumped) when the drawing came. Drawn ahead, the row comes with its diagram at its
 * size. Only when diagrams are drawn off the main thread (the hidden render window), at the lowest priority.
 */
const MAX_PENDING = 12;
const SOURCE_SCAN_LIMIT = 400;

const pending = new Map<string, MermaidTicket>();
/** Texts already looked at (by identity of the string), so a scroll does not split the same message again. */
const scanned = new Set<string>();

function mermaidSources(text: string): string[] {
  if (!/(?:```|~~~)\s*mermaid/iu.test(text)) return [];
  return messageContentBlocks(text).flatMap((block) =>
    block.type === "code" && chatPreviewKind(block.language) === "mermaid" ? [block.code] : [],
  );
}

/** Asks for the diagrams of these message texts (nearest first), unless drawn, asked for, or remote content. */
export function prefetchMermaidDiagrams(texts: Iterable<string>): void {
  if (!mermaidDrawsOffThread()) return;
  const scheme = documentColorScheme();
  for (const text of texts) {
    if (scanned.has(text)) continue;
    scanned.add(text);
    if (scanned.size > SOURCE_SCAN_LIMIT) scanned.delete(scanned.values().next().value ?? "");
    for (const source of mermaidSources(text)) {
      const key = `${scheme}\n${source}`;
      if (pending.has(key) || mermaidMayLoadRemoteContent(source) || cachedMermaidDiagram(source, scheme)) continue;
      const ticket = requestMermaidDiagram(source, scheme, MERMAID_PRIORITY.background);
      pending.set(key, ticket);
      void ticket.promise.finally(() => {
        if (pending.get(key) === ticket) pending.delete(key);
      });
      while (pending.size > MAX_PENDING) {
        const [oldest, oldestTicket] = pending.entries().next().value ?? [];
        if (oldest === undefined || !oldestTicket) break;
        pending.delete(oldest);
        oldestTicket.cancel();
      }
    }
  }
}
