import type { AgentProviderRef } from "@openbot/contracts/ipc";
import type { SidebarWaitReason } from "@openbot/ui/features/sidebar/sidebar-types";
import type { JSX } from "@solidjs/web";

export type ThreadStatus =
  | { kind: "idle" }
  | { kind: "working" }
  | { kind: "queued" }
  | { kind: "waiting"; reason: SidebarWaitReason }
  | { kind: "awaiting" }
  | { kind: "failed" }
  | { kind: "stopped" };

export interface ThreadItem {
  id: string;
  kind: "side" | "draft";
  title: string;
  updatedAt: string;
  status: ThreadStatus;
  progress?: string | undefined;
  error?: string | undefined;
  unread?: number | undefined;
  naming?: boolean | undefined;
  stem?: ThreadStem | undefined;
  provider?: AgentProviderRef | undefined;
  model?: string | undefined;
  providerAccountId?: string | undefined;
}

export interface ThreadStem {
  through: readonly boolean[];
  last: boolean;
}

export type ThreadRowMode = "tabs" | "compact" | "minimal";

export interface ThreadReadingPlace {
  messageId: string;
  offset: number;
}

export interface ThreadReadingPlaces {
  read: (taskId: string) => ThreadReadingPlace | undefined;
  write: (taskId: string, place: ThreadReadingPlace | undefined) => void;
}

export function threadBusy(status: ThreadStatus): boolean {
  return status.kind === "working" || status.kind === "waiting";
}

export interface ThreadHeaderProps {
  threads: readonly ThreadItem[];
  tabs: readonly ThreadItem[];
  archived: readonly ThreadItem[];
  activeId: string;
  canStartNew: boolean;
  onOpen: (id: string) => void;
  onNew: () => void;
  onClose: (id: string) => void;
  onCloseOthers: (id: string) => void;
  onCloseToTheRight: (id: string) => void;
  onMove: (id: string, index: number) => void;
  onArchive?: ((id: string) => void) | undefined;
  onRestore: (id: string) => void;
  olderArchived?: { loading: boolean } | undefined;
  onShowOlderArchived?: (() => void) | undefined;
  onRename?: ((id: string, title: string) => void) | undefined;
  onDelete?: ((id: string) => void) | undefined;
  onMoveToSide?: ((id: string) => void) | undefined;
  tabText?: ThreadTabText | undefined;
  tabIcon?: ((id: string) => JSX.Element) | undefined;
}

export interface ThreadTabText {
  list: string;
  actions: string;
  name: string;
  limit: number;
}

export const MAIN_THREAD_ID = "main";
export const DRAFT_THREAD_ID = "draft";
