import type { AgentProviderId, AgentProviderRef } from "@openbot/contracts/agent-providers";
import type { FeedbackOutcome } from "@openbot/contracts/feedback";
import type { TeamReportStatus } from "@openbot/contracts/fork-team-board";
import type { GoogleApp, GoogleAppsStop } from "@openbot/contracts/google-apps-usage";
import type {
  AccountUsage,
  AgentAccess,
  AgentExchangeSummary,
  AgentInstructionsChange,
  AgentModelId,
  AgentPendingRuntime,
  AgentReasoningEffort,
  AgentTask,
  AttachmentSummary,
  AvatarColor,
  AvatarHue,
  BrowserTab,
  ChannelRoutingConversationEvent,
  ClientAgentSummary,
  ConversationMemoryChange,
  ConversationMessage,
  ConversationMessageSender,
  ConversationNearPayment,
  ConversationPlan,
  ConversationQuestionPrompt,
  ConversationReaction,
  ConversationSubagent,
  ConversationTurnTrace,
  DashboardPageEventAction,
  HostedSiteConversationEvent,
  ImageGenerationInfo,
  InstalledSkill,
  McpServerConfig,
  MessageReaction,
  ModelSwitchReason,
  QueueDeliveryStatus,
  RoutineConversationEvent,
  RoutineRunConversationEvent,
  SettingLinkId,
  SkillConversationEvent,
  SkillSuggestionEvent,
  VideoGenerationInfo,
} from "@openbot/contracts/ipc";
import type { MeetTranscript } from "@openbot/team-client/meet-transcript";
import type { JSX } from "@solidjs/web";

export type MessageKind =
  | "text"
  | "thinking"
  | "exchange"
  | "question"
  | "action-marker"
  | "plan"
  | "subagents"
  | "memory-changes"
  | "near-payment"
  | "error";

export type AgentStep =
  | { id: string; kind: "thinking"; text: string }
  | { id: string; kind: "progress"; text: string; error?: string | undefined }
  | { id: string; kind: "memory"; change: ConversationMemoryChange }
  | { id: string; kind: "memory-summary"; text: string };

export interface AgentStepsFacts {
  durationMs: number;
  failed: number;
  closesTurn: boolean;
}

export type TraceSpanKind = "model" | "tool" | "waiting" | "handoff";

export type TraceSpanIcon = "agent" | "thinking" | "text" | "search" | "read" | "edit" | "command" | "web" | "tool";

export interface TraceSpan {
  id: string;
  parentId: string | null;
  name: string;
  detail?: string;
  kind: TraceSpanKind;
  icon?: TraceSpanIcon;
  failed?: boolean;
  error?: string | undefined;
  start: number;
  end: number | null;
  tokens?: number;
  cachedInput?: number;
  costUsd?: number;
  /**
   * The model requests that the provider reported for this span's own work. When set, the total
   * uses it in place of a count of the span's model children, which are segments, not requests.
   */
  modelCalls?: number;
}

export interface AgentMessagePlan extends ConversationPlan {
  stopped: boolean;
}

export type ChatActionMarkerStatus =
  | "queued"
  | "in-progress"
  | "needs-attention"
  | "completed"
  | "partial"
  | "failed"
  | "interrupted"
  | "cancelled"
  | "unavailable";

export type AgentDeliveryMarkerStatus = Exclude<ChatActionMarkerStatus, "needs-attention">;

export interface RoutineRunMarkerTransition {
  status: "queued" | RoutineRunConversationEvent["status"];
  timestamp: string;
}

export interface AgentMessageMarkerModel {
  kind: "agent-message";
  direction: "incoming" | "outgoing";
  sourceAgentId: string;
  targetDeliveries: Array<{ agentId: string; status: QueueDeliveryStatus }>;
  status: AgentDeliveryMarkerStatus;
  timestamp: string;
  messageId: string;
  replyToMessageId: string | null;
  expectsReply: boolean;
  senderTaskId?: string;
  recipientThread?: { taskId: string; title: string };
  expanded?: boolean;
  /**
   * Fork: a channel member gave work to another member (`channel_assign` / `channel_transfer`).
   * The row then names the sender before the label: "Tapa Lead asked Gotham".
   */
  channelHandoff?: "assigned" | "transferred";
  /**
   * Fork (docs/fork/FEATURES.md #134): the status of a teammate's report, from its "Status:" line;
   * `failed` for OpenBot's note that answers a failed request.
   */
  report?: { status: TeamReportStatus | "failed"; next: string | null };
}

export interface RoutineRunCardControls {
  progress?: string | undefined;
  request?: "approval" | "question" | "takeover" | undefined;
  question?: string | undefined;
  details?:
    | (() =>
        | {
            instruction: string;
            endedAt?: string | undefined;
            steps: { id: string; text: string }[];
            answer: string | undefined;
          }
        | undefined)
    | undefined;
  onExpand?: (() => void) | undefined;
  onOpenThread?: (() => void) | undefined;
  onStop?: (() => void) | undefined;
}

export interface RoutineRunMarkerModel extends Omit<RoutineRunConversationEvent, "status">, RoutineRunMarkerTransition {
  kind: "routine-run";
  sourceAgentId: string | null;
  previousTransitions?: Array<RoutineRunMarkerTransition>;
  expanded?: boolean;
  card?: boolean;
}

interface RoutineRunList {
  timestamp: string;
  runs: { id: string; marker: RoutineRunMarkerModel }[];
}

export type ChatActionMarkerModel =
  /** Fork (docs/fork/FEATURES.md #150): a `/task` card. */
  | { kind: "planner-task"; taskId: string; timestamp: string }
  | (SkillConversationEvent & {
      kind: "skill-lifecycle";
      timestamp: string;
      installMessageIds?: readonly string[];
    })
  | AgentMessageMarkerModel
  | {
      kind: "agent-message-group";
      messages: Array<{ id: string; marker: AgentMessageMarkerModel }>;
      timestamp: string;
    }
  | {
      kind: "routine-lifecycle";
      action: RoutineConversationEvent["action"];
      sourceAgentId: string | null;
      routineId: string;
      routineName: string;
      status: "completed";
      timestamp: string;
    }
  | RoutineRunMarkerModel
  | (RoutineRunList & { kind: "routine-run-cards" })
  | (RoutineRunList &
      Pick<RoutineRunMarkerModel, "routineId" | "routineName" | "expanded"> & { kind: "routine-run-group" })
  | {
      kind: "activity-group";
      groupId: string;
      entries: Array<{ id: string; marker: ChatActionMarkerModel }>;
      startedAt: string;
      timestamp: string;
      expanded: boolean;
    }
  | {
      kind: "hosted-site";
      sourceAgentId: string | null;
      action: HostedSiteConversationEvent["action"];
      status: HostedSiteConversationEvent["status"];
      operationId: string;
      siteId: string | null;
      title: string;
      hostname: string | null;
      url: string | null;
      timestamp: string;
    }
  | {
      kind: "channel-routing";
      action: ChannelRoutingConversationEvent["action"];
      agentIds: string[];
      timestamp: string;
    }
  | { kind: "marketplace-suggestion"; appId: string; timestamp: string }
  | { kind: "setting-link"; settingId: SettingLinkId; timestamp: string }
  | { kind: "usage-reading"; usage: AccountUsage; timestamp: string }
  | { kind: "google-apps-stop"; stop: GoogleAppsStop; app: GoogleApp; timestamp: string }
  | { kind: "dashboard-page"; action: DashboardPageEventAction; pageId: string; title: string; timestamp: string }
  | { kind: "custom-widget"; action: "created" | "updated"; name: string; timestamp: string }
  | (SkillSuggestionEvent & { kind: "skill-suggestion"; timestamp: string })
  | { kind: "mcp-sign-in"; mcpServerId: string; timestamp: string }
  | { kind: "server-install"; name: string | null; expiresAt: number; timestamp: string }
  | {
      kind: "feedback-sent";
      messageId: string;
      title: string;
      number: number;
      url: string;
      withdrawn: boolean;
      outcome?: FeedbackOutcome | null;
      timestamp: string;
    }
  | { kind: "context-reset"; timestamp: string }
  | { kind: "model-switch"; reason: ModelSwitchReason; text: string; timestamp: string }
  | { kind: "channel-change"; text: string; timestamp: string }
  | { kind: "vault-change"; text: string; timestamp: string }
  | { kind: "plan-continuation"; text: string; stopped: boolean; timestamp: string }
  | { kind: "no-answer"; text: string; timestamp: string }
  | { kind: "sign-in-failure"; provider: AgentProviderId; text: string; timestamp: string }
  | {
      kind: "instructions-change";
      agentId: string | null;
      change: AgentInstructionsChange | null;
      text: string;
      timestamp: string;
    }
  | {
      kind: "unavailable";
      label: string;
      timestamp: string;
    };

export interface MessageCitation {
  number: number;
  label: string;
  url: string;
  host?: string;
}

export interface MessageReactionSummary {
  emojis: MessageReaction[];
  overflowCount?: number;
}

export type MeetTranscriptModel = MeetTranscript<AgentMessage>;

export interface AgentMessage {
  meetTranscript?: MeetTranscriptModel;
  meetSpeaker?: string;
  id: string;
  turnId?: string | undefined;
  turnStartedAt?: string | undefined;
  author: "you" | "agent";
  body: string;
  time: string;
  createdAt?: string;
  streaming?: boolean;
  animate?: boolean | undefined;
  itemType?: string | undefined;
  kind?: MessageKind;
  status?: string | undefined;
  /**
   * Fork (docs/fork/FEATURES.md, "Long turns stay visible"): a message sent into the agent's running
   * turn. `seenTime` is when the agent read it, or null while it waits for the current step.
   */
  receipt?: { seenTime: string | null } | undefined;
  senderAgentId?: string | undefined;
  senderMember?: ConversationMessageSender | undefined;
  replyToMessageId?: string | null | undefined;
  steered?: true | undefined;
  channelHandoff?: true | undefined;
  attachments?: AttachmentSummary[] | undefined;
  voiceRecording?: AttachmentSummary | undefined;
  imageGeneration?: ImageGenerationInfo | undefined;
  videoGeneration?: VideoGenerationInfo | undefined;
  questionPrompt?: ConversationQuestionPrompt | undefined;
  uiBlock?: NonNullable<ConversationMessage["uiBlock"]>;
  nearPayment?: ConversationNearPayment | undefined;
  citations?: MessageCitation[];
  exchange?: AgentExchangeSummary | undefined;
  reaction?: MessageReaction | null | undefined;
  reactions?: ConversationReaction[];
  reactionSummary?: MessageReactionSummary;
  routine?:
    | {
        routineId: string;
        runId: string;
        name: string;
        scheduledFor: string;
      }
    | undefined;
  actionMarker?: ChatActionMarkerModel | undefined;
  items?: string[];
  itemIds?: string[];
  itemCreatedAt?: string[];
  itemStreaming?: boolean[];
  plan?: AgentMessagePlan | undefined;
  subagents?: ConversationSubagent[] | undefined;
  memoryChanges?: ConversationMemoryChange[] | undefined;
  trace?: ConversationTurnTrace | undefined;
}

export interface AgentProfile {
  id: string;
  setupGuide?: true;
  name: string;
  title: string;
  description: string;
  notifications: boolean;
  provider: AgentProviderRef;
  model: AgentModelId;
  reasoningEffort: AgentReasoningEffort;
  providerAccountId?: string | undefined;
  access?: AgentAccess | undefined;
  computerUse?: boolean | undefined;
  allowAutomation?: boolean | undefined;
  allowNewChat?: boolean | undefined;
  quickAcknowledgement?: boolean | undefined;
  memory?: boolean | undefined;
  ownBrowserSession?: boolean | undefined;
  browserProfileId?: string | undefined;
  fastMode?: boolean | undefined;
  ultrafast?: boolean | undefined;
  busyMessageMode?: ClientAgentSummary["busyMessageMode"];
  taskLimit?: ClientAgentSummary["taskLimit"];
  backupModels?: ClientAgentSummary["backupModels"];
  additionalFolders?: ClientAgentSummary["additionalFolders"];
  excludedFolders?: ClientAgentSummary["excludedFolders"];
  usageLimitReturn?: ClientAgentSummary["usageLimitReturn"];
  pendingRuntime?: AgentPendingRuntime | undefined;
  threadId: string | null;
  workspacePath?: string;
  avatarSeed: string;
  avatarHue: AvatarHue | null;
  avatarColor?: AvatarColor | null;
  chatColor?: AvatarColor | undefined;
  liveVoice?: ClientAgentSummary["liveVoice"];
  spokenVoice?: ClientAgentSummary["spokenVoice"];
  avatarUrl: string | null;
  marketplaceSource?: NonNullable<ClientAgentSummary["marketplaceSource"]>;
  updatedAt?: string | null;
  time: string;
  preview: string;
}

export type ComposerAgent = Pick<
  AgentProfile,
  "id" | "name" | "title" | "description" | "avatarSeed" | "avatarHue" | "avatarColor" | "avatarUrl" | "chatColor"
>;

export type ComposerSkill = Pick<
  InstalledSkill,
  "skillId" | "slug" | "name" | "state" | "enabled" | "origin" | "description" | "problem"
> & {
  owners?: readonly ComposerAgent[] | undefined;
};

export type ComposerMcpServer = Pick<
  McpServerConfig,
  "id" | "name" | "enabled" | "transport" | "command" | "args" | "url"
>;

export interface ComposerApp {
  id: string;
  name: string;
  description: string;
  iconUrl: string | null;
  mark?: (() => JSX.Element) | undefined;
}

export type ComposerBrowserTab = Pick<BrowserTab, "id" | "title" | "url">;

export type ComposerThread = Pick<AgentTask, "id" | "title" | "state" | "outcome" | "progress" | "error">;

export interface ComposerSection {
  id: string;
  name: string;
  detail?: string | undefined;
}

export interface ComposerModel {
  /** Encoded model tag id: `encodeModelTagId({ provider, model, accountId })`. */
  id: string;
  provider: AgentProviderId;
  model: string;
  /** Human-readable model name (e.g. "GPT-5.4", "Claude Opus 4.7"). */
  name: string;
  /** Provider or harness display label (e.g. "Codex", "Claude", "DeepSeek"). */
  providerName: string;
  /** Account ID when targeting a specific provider account. */
  accountId?: string | undefined;
  /** Account display label when the provider has multiple signed-in accounts. */
  accountLabel?: string | undefined;
  /** Label shown in chips and serialized into `@[displayLabel](model:...)`. */
  displayLabel: string;
  /** Extra search terms (raw model ID, provider ID, custom harness name). */
  searchText?: string | undefined;
}

export interface ComposerThreadMessageMatch {
  threadId: string;
  body: string;
}
