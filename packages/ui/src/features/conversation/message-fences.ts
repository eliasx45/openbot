// Fork (docs/fork/FEATURES.md #151): fenced blocks in chat messages that show as live components instead of
// code, by language. The app registers them (the planner's ```openbot-planner item cards); without a
// registration a block shows as code, as before.

import type { JSX } from "@solidjs/web";

export interface MessageFenceProps {
  code: string;
  streaming: boolean;
}

export type MessageFenceComponent = (props: MessageFenceProps) => JSX.Element;

const fences = new Map<string, MessageFenceComponent>();

function fenceName(language: string | undefined): string {
  return language?.trim().split(/\s+/u)[0]?.toLowerCase() ?? "";
}

export function registerMessageFence(language: string, component: MessageFenceComponent): () => void {
  const name = fenceName(language);
  fences.set(name, component);
  return () => {
    if (fences.get(name) === component) fences.delete(name);
  };
}

export function messageFence(language: string | undefined): MessageFenceComponent | null {
  return fences.get(fenceName(language)) ?? null;
}
