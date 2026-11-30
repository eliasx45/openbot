import type { MermaidSvgSize } from "@openbot/contracts/chat-preview";
import { prefersReducedMotion } from "@openbot/ui/utils";
import { createEffect, createMemo, createSignal, onCleanup, onSettled, untrack } from "solid-js";
import { documentColorScheme } from "../../document-color-scheme";
import { type DiagramViewportState, watchDiagramViewport } from "./diagram-viewport";
import {
  cachedMermaidDiagram,
  forgetMermaidDiagram,
  MERMAID_PRIORITY,
  type MermaidDiagram,
  type MermaidTicket,
  type ReadyMermaidDiagram,
  rememberedMermaidSize,
  requestMermaidDiagram,
  retainMermaidDiagram,
} from "./mermaid-diagram";

type FailedMermaidDiagram = Exclude<MermaidDiagram, ReadyMermaidDiagram>;

export interface MermaidPreview {
  shown: () => ReadyMermaidDiagram | undefined;
  leaving: () => ReadyMermaidDiagram | undefined;
  entering: () => boolean;
  failure: () => FailedMermaidDiagram | undefined;
  reservedSize: () => MermaidSvgSize | null;
  estimatedHeight: () => number;
  loaded: (diagram: ReadyMermaidDiagram) => void;
  entered: () => void;
  retry: () => void;
}

const ESTIMATE_LINE_HEIGHT = 16;
const ESTIMATE_MIN_HEIGHT = 160;
const ESTIMATE_MAX_HEIGHT = 396;
const LEAVING_FALLBACK_MS = 400;

export function createMermaidPreview(options: {
  source: () => string;
  enabled: () => boolean;
  watched: () => boolean;
  element: () => Element | undefined;
}): MermaidPreview {
  const initial = untrack(() =>
    options.enabled() ? cachedMermaidDiagram(options.source(), documentColorScheme()) : undefined,
  );
  const [shown, setShown] = createSignal<ReadyMermaidDiagram | undefined>(
    initial?.status === "ready" ? initial : undefined,
  );
  const [failure, setFailure] = createSignal<FailedMermaidDiagram | undefined>(
    initial && initial.status !== "ready" ? initial : undefined,
  );
  const [leaving, setLeaving] = createSignal<ReadyMermaidDiagram | undefined>(undefined);
  const [enteringKey, setEnteringKey] = createSignal<string | undefined>(undefined);
  const [viewport, setViewport] = createSignal<DiagramViewportState>({ near: false, visible: false });
  const [attempt, setAttempt] = createSignal(0);
  const releases = new Map<string, () => void>();
  let ticket: { key: string; value: MermaidTicket } | undefined;

  const hold = (diagram: ReadyMermaidDiagram) => {
    if (!releases.has(diagram.key)) releases.set(diagram.key, retainMermaidDiagram(diagram));
  };
  const unhold = (diagram: ReadyMermaidDiagram) => {
    releases.get(diagram.key)?.();
    releases.delete(diagram.key);
  };
  if (initial?.status === "ready") hold(initial);

  const settleLeaving = () => {
    const old = untrack(leaving);
    if (!old) return;
    setLeaving(undefined);
    if (old.key !== untrack(shown)?.key) unhold(old);
  };

  const sameDiagramSource = (left: ReadyMermaidDiagram, right: ReadyMermaidDiagram): boolean =>
    left.key.slice(left.key.indexOf("\n") + 1) === right.key.slice(right.key.indexOf("\n") + 1);

  const show = (next: MermaidDiagram, instant = false) => {
    if (next.status !== "ready") {
      setFailure(next);
      return;
    }
    setFailure(undefined);
    const current = untrack(shown);
    if (current?.key === next.key) return;
    hold(next);
    settleLeaving();
    const animate = !instant && !prefersReducedMotion();
    if (current && animate && untrack(viewport).visible) setLeaving(current);
    else if (current) unhold(current);
    setEnteringKey(animate ? next.key : undefined);
    setShown(next);
  };

  const dropTicket = () => {
    ticket?.value.cancel();
    ticket = undefined;
  };

  createEffect(
    () => {
      attempt();
      if (!options.enabled()) return null;
      const view = viewport();
      return { source: options.source(), scheme: documentColorScheme(), near: view.near, visible: view.visible };
    },
    (request) => {
      if (request === null) {
        dropTicket();
        return;
      }
      const cached = cachedMermaidDiagram(request.source, request.scheme);
      if (cached) {
        dropTicket();
        const current = untrack(shown);
        const themeCrossfade = cached.status === "ready" && current !== undefined && sameDiagramSource(current, cached);
        show(cached, !themeCrossfade);
        return;
      }
      if (!request.near) {
        dropTicket();
        return;
      }
      const key = `${request.scheme}\n${request.source}`;
      const priority = request.visible ? MERMAID_PRIORITY.visible : MERMAID_PRIORITY.near;
      if (ticket?.key === key) {
        ticket.value.prioritize(priority);
        return;
      }
      dropTicket();
      const value = requestMermaidDiagram(request.source, request.scheme, priority);
      ticket = { key, value };
      void value.promise.then((result) => {
        if (ticket?.value !== value) return;
        ticket = undefined;
        show(result);
      });
    },
  );

  onSettled(() => {
    const element = options.element();
    if (!element || !untrack(options.watched)) return;
    return watchDiagramViewport(element, setViewport);
  });

  onCleanup(() => {
    dropTicket();
    for (const release of releases.values()) release();
    releases.clear();
  });

  const reservedSize = createMemo(() => (options.enabled() ? rememberedMermaidSize(options.source()) : null));

  return {
    shown,
    leaving,
    entering: () => {
      const key = enteringKey();
      return key !== undefined && key === shown()?.key;
    },
    failure,
    reservedSize,
    estimatedHeight: () =>
      Math.min(
        ESTIMATE_MAX_HEIGHT,
        Math.max(ESTIMATE_MIN_HEIGHT, options.source().split("\n").length * ESTIMATE_LINE_HEIGHT),
      ),
    loaded: (diagram) => {
      if (untrack(enteringKey) !== diagram.key) return;
      requestAnimationFrame(() => {
        if (untrack(enteringKey) === diagram.key) setEnteringKey(undefined);
        if (untrack(leaving)) setTimeout(settleLeaving, LEAVING_FALLBACK_MS);
      });
    },
    entered: settleLeaving,
    retry: () => {
      const failed = untrack(failure);
      if (failed) forgetMermaidDiagram(untrack(options.source), documentColorScheme());
      setFailure(undefined);
      setAttempt((count) => count + 1);
    },
  };
}
