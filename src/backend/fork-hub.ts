import type { PageUse } from "@openbot/contracts/fork-saved-apps";
import type { TeamBoard } from "@openbot/contracts/fork-team-board";
/**
 * Fork: the fork's own services, reachable from the few upstream functions that call into them
 * (prompt building, turn ends) without threading them through upstream constructors. Keeping the
 * upstream diff small keeps `git merge upstream/main` easy. `AgentService` fills it at start and
 * clears it at stop. See docs/fork/FEATURES.md.
 */

import type { ChannelMessage } from "@openbot/contracts/ipc";
import type { LauncherAskAnswer, LauncherOpenInput } from "@openbot/contracts/planner-launcher";
import type { AgentProvider } from "./agent-client";
import type { CollectionsStore } from "./agent-data/collections-store";
import type { ForkCacheCompact } from "./fork-cache-compact";
import type { ForkComposio } from "./fork-composio";
import type { ForkFollowThrough } from "./fork-follow-through";
import type { ForkGoals } from "./fork-goals";
import type { ForkMemory } from "./fork-memory";
import type { ForkProviderRestart } from "./fork-provider-hang";
import type { ForkRestartResume } from "./fork-restart-resume";
import type { ForkSectionInheritance } from "./fork-section-inheritance";
import type { ForkTeamGuards } from "./fork-team-guards";
import type { ForkTeamWatchdog } from "./fork-team-watchdog";
import type { ForkVoiceNotes } from "./fork-voice-notes";
import type { MagicLines } from "./planner/magic-lines";
import type { PlannerLauncher } from "./planner/planner-launcher";
import type { PlannerSlash } from "./planner/planner-slash";
import type { PlannerStore } from "./planner/planner-store";
import type { EventKitPort } from "./planner/sync/eventkit-port";
import type { PlannerSync } from "./planner/sync/planner-sync";

/** Fork (docs/fork/FEATURES.md, "Agents ride out a network drop"): what a turn end of an agent's own chat tells it. */
export interface ForkNetworkResume {
  turnFailed(input: {
    agentId: string;
    turnId: string;
    provider: string;
    error: string;
    requestMessageId: string | null;
    requestText: string | null;
  }): void;
  turnCompleted(agentId: string): void;
  /**
   * Fork (docs/fork/FEATURES.md #131): OpenBot ended a hung provider during this turn. Opens a wait that
   * resumes the chat once the agent is idle; returns its id, or null at the resume limit.
   */
  providerRestarted(input: {
    agentId: string;
    turnId: string;
    provider: AgentProvider;
    outcome: string;
    error: string | null;
    requestMessageId: string | null;
    requestText: string | null;
    restart: ForkProviderRestart;
    /** Teammate requests the turn worked on: the resume answers them. */
    teammateRequests: { messageId: string; requesterName: string }[];
  }): string | null;
}

/** Fork (docs/fork/FEATURES.md #107): an agent's final answer of a turn in a channel goes to its outbound webhook. */
export interface ForkChannelWebhooks {
  turnAnswered(input: {
    channelId: string;
    channelName: string;
    message: ChannelMessage;
    origin: "member" | "routine" | "other";
  }): void;
}

/** Fork (docs/fork/FEATURES.md #123): a new chat page (html_render) can be a new version of a saved app. */
export interface ForkSavedAppsHook {
  pageAdded(page: {
    agentId: string;
    threadId: string;
    messageId: string;
    attachmentId: string;
    title: string;
    /** html_render `uses` (phase C): kept by main where the page cannot change it. */
    uses: readonly PageUse[];
  }): void;
}

/** Fork (docs/fork/FEATURES.md, "⌥Space launcher"): what the backend may do with the launcher window. */
export interface ForkLauncherHook {
  /** Shows the launcher without taking the focus (`open_launcher`, only when the user asks). */
  open(input: LauncherOpenInput): Promise<boolean>;
  /** An Ask run answered. */
  answer(answer: LauncherAskAnswer): void;
}

export const forkHub: {
  goals: ForkGoals | null;
  memory: ForkMemory | null;
  composio: ForkComposio | null;
  cacheCompact: ForkCacheCompact | null;
  restartResume: ForkRestartResume | null;
  /** Fork (docs/fork/FEATURES.md #130): team follow-through. */
  followThrough: ForkFollowThrough | null;
  /** Fork (docs/fork/FEATURES.md #135): guards on agent-to-agent messages, and the team watchdog. */
  teamGuards: ForkTeamGuards | null;
  teamWatchdog: ForkTeamWatchdog | null;
  voiceNotes: ForkVoiceNotes | null;
  networkResume: ForkNetworkResume | null;
  /** Fork (docs/fork/FEATURES.md #108): shared defaults per sidebar section. The main process sets it. */
  sections: ForkSectionInheritance | null;
  channelWebhooks: ForkChannelWebhooks | null;
  savedApps: ForkSavedAppsHook | null;
  /** Fork (docs/fork/FEATURES.md #134): a lead's team board, read from the mailbox. */
  teamBoard: ((leadId: string | null, hours: number) => TeamBoard) | null;
  /** Fork (docs/fork/FEATURES.md #146): the planner's store, its one write path. */
  planner: PlannerStore | null;
  /** Fork (docs/fork/FEATURES.md #150): `/task`, task drafts and their runs. */
  plannerSlash: PlannerSlash | null;
  /** Fork (docs/fork/FEATURES.md, "Planner calendar sync"): Apple Calendar, Apple Reminders and Google. */
  plannerSync: PlannerSync | null;
  /** Fork (WP-MAGIC, "Magic Lines ✦"): AI answers at the end of note lines, presets, the cost guard. */
  magicLines: MagicLines | null;
  /** Fork ("Planner calendar sync"): the macOS EventKit bridge (or a fake in test copies). The main process sets it. */
  eventKit: EventKitPort | null;
  collections: CollectionsStore | null;
  /** Fork (docs/fork/FEATURES.md, "⌥Space launcher"): the launcher's Ask, by the backend. */
  plannerLauncher: PlannerLauncher | null;
  /** Fork ("⌥Space launcher"): the launcher window. The main process sets it (null on a server). */
  launcher: ForkLauncherHook | null;
} = {
  goals: null,
  memory: null,
  composio: null,
  cacheCompact: null,
  restartResume: null,
  followThrough: null,
  teamGuards: null,
  teamWatchdog: null,
  voiceNotes: null,
  networkResume: null,
  sections: null,
  channelWebhooks: null,
  savedApps: null,
  teamBoard: null,
  planner: null,
  plannerSlash: null,
  plannerSync: null,
  magicLines: null,
  eventKit: null,
  collections: null,
  plannerLauncher: null,
  launcher: null,
};
