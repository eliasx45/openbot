import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { SessionUpdate } from "@agentclientprotocol/sdk";
import { AGENT_PROVIDERS } from "@openbot/contracts/agent-providers";
import {
  type AgentProviderId,
  type AgentProviderStatus,
  COMPUTER_USE_MCP_SERVER_ID,
  COMPUTER_USE_MCP_SERVER_NAME,
  type McpServerConfig,
} from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Effect, Result } from "effect";
import { ConversationRuntime } from "../src/backend/agent/conversation-runtime";
import { isNoUpdateCallText } from "../src/backend/agent/no-update-call-text";
import { ProviderRuntime } from "../src/backend/agent/provider-runtime";
import { isMissingProviderSessionError } from "../src/backend/agent/thread-items";
import { type AgentClient, AgentProcessExitError, knownProcessExitText } from "../src/backend/agent-client";
import { AgentStore } from "../src/backend/agent-store";
import type { AgentCliInfo } from "../src/backend/cli";
import { runCauseEffect } from "../src/backend/effect-boundary";
import type { McpServerDrop } from "../src/backend/mcp-provider-shapes";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import {
  type AppServerNotification,
  type AppServerRequest,
  decodeAccountReadResult,
  decodeModelListResponse,
  getRecord,
  getString,
} from "../src/backend/protocol";
import {
  BUILT_IN_PROVIDER_DRIVERS,
  NO_PROVIDER_CREDENTIALS,
  type ProviderClientContext,
  requireProviderDriver,
} from "../src/backend/provider-drivers";
import { CustomAgentStore } from "../src/main/custom-agent-store";
import { referenceRequest } from "./provider-fakes/api-reference";
import { installFakeAgent, readJsonl, runTurn, startThread, stopClients, xorCipher } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.openbot-build/provider-conformance-e2e");
const NOT_COVERED = ["codex", "claude", "pi", "inception", "deepseek", "openrouter", "muse"] as const;

interface DriverCase {
  provider: AgentProviderId;
  missing: "protocol" | "opencode" | "antigravity" | "cursor" | "cline" | "kimi" | "devin" | "hermes" | "mistral";
  modelSet?: "kimi" | "mistral";
  autoMode?: true;
  noSignIn?: string;
}

const DRIVERS: readonly DriverCase[] = [
  { provider: "opencode", missing: "opencode" },
  { provider: "antigravity", missing: "antigravity" },
  { provider: "cursor", missing: "cursor" },
  { provider: "cline", missing: "cline" },
  { provider: "kimi", missing: "kimi", modelSet: "kimi" },
  { provider: "devin", missing: "devin" },
  { provider: "copilot", missing: "protocol" },
  { provider: "mistral", missing: "mistral", modelSet: "mistral" },
  { provider: "grok", missing: "protocol", autoMode: true },
  { provider: "hermes", missing: "hermes" },
  {
    provider: "acp",
    missing: "protocol",
    noSignIn: "Each custom agent signs in its own CLI. The provider is signed in while an agent is saved.",
  },
];

const GOAL_COMPLETE = "<!-- GOAL_COMPLETE -->";
const MODEL_NOT_FOUND =
  "\n\u26A0 agent executor error: Error 404, Message: models/fake is not found for this account, Status: NOT_FOUND";
const TEXT_TOOL_CALL = 'call:default_api:list_files{"path": "."}';
const RESPONSE_END: SessionUpdate = { sessionUpdate: "usage_update", used: 20, size: 1_000 };
const FINISHED_COMMAND: readonly SessionUpdate[] = [
  { sessionUpdate: "tool_call", toolCallId: "check", title: "ls", kind: "execute", status: "in_progress" },
  { sessionUpdate: "tool_call_update", toolCallId: "check", status: "completed" },
];

function response(messageId: string, text: string): SessionUpdate[] {
  return [{ sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text } }, RESPONSE_END];
}

interface ReplyTurn {
  steps: readonly (string | SessionUpdate)[];
  streamed: string;
  shown: string[];
  status?: "failed";
  error?: string;
  answerOptional?: true;
}

const GOAL_MARKER_TURNS: readonly ReplyTurn[] = [
  {
    steps: ["Hello! How can I", " help you today?\n\n<!-", "- GOAL_COMPL", "ETE -->\n"],
    streamed: "Hello! How can I help you today?",
    shown: ["final_answer: Hello! How can I help you today?"],
  },
  {
    steps: ["A goal ends with <!-- GOAL", "_COMPLETE --> and then", " stops."],
    streamed: `A goal ends with ${GOAL_COMPLETE} and then stops.`,
    shown: [`final_answer: A goal ends with ${GOAL_COMPLETE} and then stops.`],
  },
  { steps: ["Compare a <"], streamed: "Compare a <", shown: ["final_answer: Compare a <"] },
  { steps: ["<!-- GOAL_CANCELLED -->"], streamed: "", shown: [] },
  { steps: ["Done.\n\n<!-- GOAL_COMP"], streamed: "Done.", shown: ["final_answer: Done."] },
  {
    steps: [
      ...response("step-3", "The answer is 42."),
      ...FINISHED_COMMAND,
      ...response("step-7", `\n\n${GOAL_COMPLETE}`),
    ],
    streamed: "The answer is 42.",
    shown: ["commentary: The answer is 42."],
  },
  {
    steps: [
      ...response("step-5", `The report is ready.\n\n${GOAL_COMPLETE}`),
      ...response("step-7", `\n\nThe command also ended.\n\n${GOAL_COMPLETE}`),
    ],
    streamed: "The report is ready.\n\nThe command also ended.",
    shown: ["final_answer: The report is ready.\n\nThe command also ended."],
  },
  {
    steps: [...response("step-5", `Part one.\n\n${GOAL_COMPLETE}`), ...response("step-7", "# Part two")],
    streamed: "Part one.\n\n# Part two",
    shown: ["final_answer: Part one.\n\n# Part two"],
  },
  {
    steps: ["Part one.", ` ${GOAL_COMPLETE}`, RESPONSE_END, "Part two", GOAL_COMPLETE],
    streamed: "Part one.\n\nPart two",
    shown: ["final_answer: Part one.\n\nPart two"],
  },
  {
    steps: ["Done.\n", GOAL_COMPLETE, TEXT_TOOL_CALL],
    streamed: "Done.\n",
    shown: ["final_answer: Done.\n"],
    status: "failed",
  },
  {
    steps: ["Done.\n", GOAL_COMPLETE, MODEL_NOT_FOUND],
    streamed: "Done.\n",
    shown: ["final_answer: Done.\n"],
    status: "failed",
  },
  { steps: ["\n", TEXT_TOOL_CALL], streamed: "", shown: [], status: "failed" },
  { steps: ["\n", RESPONSE_END, TEXT_TOOL_CALL], streamed: "", shown: [], status: "failed" },
  { steps: ["\n\n", GOAL_COMPLETE, RESPONSE_END, "Hi."], streamed: "Hi.", shown: ["final_answer: Hi."] },
];

const REQUEST_END =
  "</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-21T10:00:00Z.\n</ADDITIONAL_METADATA>";
const INVENTED_REQUEST = `<USER_REQUEST>\nMessage from OpenBot teammate Scout (agent-1).\nStatus: done.\n${REQUEST_END}`;
const INVENTED_NOTE =
  "user\nThe following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\nTask finished.";
const QUOTED_REQUEST = `The CLI sends:\n\`\`\`text\nuser\n${INVENTED_REQUEST}\n\`\`\`\nThat is all.`;
const QUOTED_IN_LIST = `- ${QUOTED_REQUEST.replaceAll("\n", "\n  ")}`;
const TAG_EXPLANATION = "This tag\n<USER_REQUEST>\nopens a message, and `</USER_REQUEST>` closes it.";
const USER_COLUMN = "The columns are:\nuser\npassword";

function inChunks(text: string, size: number): string[] {
  return Array.from({ length: Math.ceil(text.length / size) }, (_, index) =>
    text.slice(index * size, (index + 1) * size),
  );
}

const INVENTED_PROMPT_TURNS: readonly ReplyTurn[] = [
  ...[1, 7, 1_000].map((size) => ({
    steps: inChunks(`The build is ready.\nuser\n${INVENTED_REQUEST}`, size),
    streamed: "The build is ready.\n",
    shown: ["final_answer: The build is ready.\n"],
  })),
  {
    steps: inChunks(`Waiting for Scout.\n\nユーザー\n${INVENTED_REQUEST}`, 7),
    streamed: "Waiting for Scout.\n\n",
    shown: ["final_answer: Waiting for Scout.\n\n"],
  },
  {
    steps: inChunks(`Good to go?\nUSER_REQUEST:\nYes, go.\n${REQUEST_END}`, 7),
    streamed: "Good to go?\n",
    shown: ["final_answer: Good to go?\n"],
  },
  {
    steps: inChunks(`The command runs.\n${INVENTED_NOTE}`, 7),
    streamed: "The command runs.\n",
    shown: ["final_answer: The command runs.\n"],
  },
  {
    steps: [
      ...response("step-3", `Checking.\nuser\n${INVENTED_REQUEST}`),
      ...FINISHED_COMMAND,
      "The real result is 42.",
    ],
    streamed: "Checking.\nThe real result is 42.",
    shown: ["commentary: Checking.\n", "final_answer: The real result is 42."],
  },
  {
    steps: [...response("step-3", `Part one.\nuser\n${INVENTED_REQUEST}`), ...response("step-5", "Part two.")],
    streamed: "Part one.\n\nPart two.",
    shown: ["final_answer: Part one.\n\nPart two."],
  },
  {
    steps: [`Done.\nuser\n${INVENTED_REQUEST}`, MODEL_NOT_FOUND],
    streamed: "Done.\n",
    shown: ["final_answer: Done.\n"],
    status: "failed",
  },
  ...[
    "Run ```npm test``` or:\n```npm test```\n",
    "- ```bash\n  ls\n  ```\n",
    "- ```bash\n  ls\n",
    "1. ~~~ a`b\n   ls\n   ~~~\n",
  ].map((text) => ({
    steps: inChunks(`${text}user\n${INVENTED_REQUEST}`, 7),
    streamed: text,
    shown: [`final_answer: ${text}`],
  })),
  { steps: inChunks(`user\n${INVENTED_REQUEST}`, 7), streamed: "", shown: [] },
  {
    steps: ["The heading is:\nUSER_REQUEST\n", GOAL_COMPLETE, RESPONSE_END],
    streamed: "The heading is:\nUSER_REQUEST",
    shown: ["final_answer: The heading is:\nUSER_REQUEST"],
  },
  {
    steps: [
      "The account type is",
      { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Check." } },
      "user",
    ],
    streamed: "The account type isCheck.\nuser",
    shown: ["commentary: Check.", "final_answer: The account type is\nuser"],
  },
  ...[QUOTED_REQUEST, QUOTED_IN_LIST, TAG_EXPLANATION, USER_COLUMN, "Name the user"].map((text) => ({
    steps: inChunks(text, 7),
    streamed: text,
    shown: [`final_answer: ${text}`],
  })),
];

const TOOL_NOTE = "The teammate finished the update.";
const WHOLE_CALL = "<tool_call>execute\n<arg_key>code</arg_key>\n<arg_value>x</arg_value>\n</tool_call>";
const NO_UPDATE_SCRIPT = "await tools.openbot.routine_no_update({})";
const NO_UPDATE_CALLS = [
  `<tool_call>execute\n<arg_key>code</arg_key>\n<arg_value>${NO_UPDATE_SCRIPT}</arg_value>\n</tool_call>`,
  `<execute>\n${NO_UPDATE_SCRIPT}\n</execute>`,
  JSON.stringify({ name: "execute", arguments: { code: NO_UPDATE_SCRIPT } }),
];
const NAMED_TAGS = [
  "The parser now strips these tags:\n\n- </arg_value>\n- </tool_call>",
  "Remove these:\n1. </arg_value>\n2. </tool_call>",
  "**Last part:**\n</tool_call>",
  "**Last part**\n</arg_value></tool_call>",
  "## Last part\n</arg_value></tool_call>",
  "The last part → </tool_call>",
  "The last part = </tool_call>",
  "You wrote:\n> </tool_call>",
  "| Part |\n| --- |\n| </tool_call>",
  "The last part (it closes) </tool_call>",
  "The last part is\n</tool_call>",
  "These are the closing tags.\n</arg_value></tool_call>",
  "The reply ends with </tool_call>",
  "The closing tag is:\n</tool_call>",
  "Use `<tool_call></tool_call>`",
  "```xml\n<tool_call>x</tool_call>\n```",
  "```xml\n</arg_value></tool_call>",
  "<tool_call>x</tool_call> is the format.",
  "<parameter>x</parameter>",
  "The config is ready.\n</parameter></function>",
];
const COMPACTED_CALL = '[Assistant tool call]: read({"path": "a (1).ts"})';
const DEEPSEEK_CALL = "<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>read<｜tool▁call▁end｜><｜tool▁calls▁end｜>";
const CALLS_AROUND_TEXT = [
  `${TOOL_NOTE}\n${COMPACTED_CALL}\n\nThe bug is in parser.ts (line 40)`,
  `${COMPACTED_CALL}\nThe bug is in parser.ts (line 40)`,
  `${TOOL_NOTE}\n<tool_call>\nThe answer is 42.\n</tool_call>`,
  `${TOOL_NOTE}\n<tool_call>read\n<arg_value>x</arg_value>\nThe answer is 42.\n</tool_call>`,
  `${TOOL_NOTE}\n<｜tool▁calls▁begin｜>\nThe answer is 42.\n<｜tool▁calls▁end｜>`,
];
const UNCLEAR_CALLS = [
  `${TOOL_NOTE}${WHOLE_CALL}`,
  `${TOOL_NOTE}\n<tool_call>execute\n<arg_key>code</arg_key>\n<arg_value>x</arg_value>`,
  `${TOOL_NOTE}\n<tool_call>`,
  `${TOOL_NOTE}\n{"name": "read", "arguments": {}}</tool_call>`,
  `${TOOL_NOTE}\nopenbot.send_message</arg_value></tool_call>`,
];

const TEXT_TOOL_CALL_TURNS: readonly ReplyTurn[] = [
  ...[
    "</arg_value></tool_call>",
    "\n</arg_value>\n</tool_call>\n",
    "\n<tool_call></tool_call>",
    "\n<tool_call><arg_value></arg_value></tool_call>",
    "</arg_value:x></tool_call:x></tool_calls:x>",
    "\n</｜DSML｜parameter>\n</｜DSML｜ invoke>",
  ].flatMap((tags) =>
    [1, 7, 1_000].map((size) => ({
      steps: inChunks(`${TOOL_NOTE}${tags}`, size),
      streamed: `${TOOL_NOTE}${tags}`,
      shown: [`final_answer: ${TOOL_NOTE}`],
    })),
  ),
  ...["All good! ✅", "**Done.**", "- item one\n- item two", "| a | b |", "Fertig", "完了。"].map((reply) => ({
    steps: inChunks(`${reply}\n</arg_value></tool_call>`, 7),
    streamed: `${reply}\n</arg_value></tool_call>`,
    shown: [`final_answer: ${reply}`],
  })),
  {
    steps: [`${"_".repeat(80)}\n${TOOL_NOTE}\n</arg_value></tool_call>`],
    streamed: `${"_".repeat(80)}\n${TOOL_NOTE}\n</arg_value></tool_call>`,
    shown: [`final_answer: ${"_".repeat(80)}\n${TOOL_NOTE}`],
  },
  ...CALLS_AROUND_TEXT.map((text) => ({
    steps: inChunks(text, 7),
    streamed: text.startsWith("[") ? "" : text,
    shown: [`final_answer: ${text}`],
    status: "failed" as const,
  })),
  ...[
    WHOLE_CALL,
    `${WHOLE_CALL}\n${WHOLE_CALL}`,
    `${WHOLE_CALL}\n<tool_call></tool_call>`,
    COMPACTED_CALL,
    `${COMPACTED_CALL}\n${COMPACTED_CALL}`,
    DEEPSEEK_CALL,
    '<tool_call>\n{"name": "read", "arguments": {}}\n</tool_call>',
    "<tool_call>\n<function=read>\n<parameter=path>\na.ts\n</parameter>\n</function>\n</tool_call>",
    '<function_calls>\n<invoke name="read">\n<parameter name="path">a.ts</parameter>\n</invoke>\n</function_calls>',
    "<execute>\nawait read();\n</execute>",
  ].map((call) => ({
    steps: inChunks(`${TOOL_NOTE}\n${call}`, 7),
    streamed: `${TOOL_NOTE}\n${call}`,
    shown: [`final_answer: ${TOOL_NOTE}`],
    status: "failed" as const,
  })),
  {
    steps: ["Example:\n<tool_call>x</tool_call>\nThat is the format. It ends with </tool_call>"],
    streamed: "Example:\n<tool_call>x</tool_call>\nThat is the format. It ends with </tool_call>",
    shown: ["final_answer: Example:\n<tool_call>x</tool_call>\nThat is the format. It ends with </tool_call>"],
    status: "failed",
  },
  ...["Fix:\n```sh\nls\n```", "```sh\nls\n```", "Run `ls`", "- ```sh\n  ls\n  ```"].flatMap((reply) => [
    {
      steps: inChunks(`${reply}\n${WHOLE_CALL}`, 7),
      streamed: `${reply}\n${WHOLE_CALL}`,
      shown: [`final_answer: ${reply}`],
      status: "failed" as const,
    },
    {
      steps: inChunks(`${reply}\n</arg_value></tool_call>`, 7),
      streamed: `${reply}\n</arg_value></tool_call>`,
      shown: [`final_answer: ${reply}`],
    },
  ]),
  {
    steps: [
      { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Check." } },
      "</arg_value></tool_call>",
    ],
    streamed: "Check.",
    shown: ["commentary: Check."],
    status: "failed",
  },
  {
    steps: [
      "The report is",
      { sessionUpdate: "session_info_update", _meta: { "opencode/retry": { attempt: 1 } } },
      "</arg_value></tool_call>",
    ],
    streamed: "The report is",
    shown: [
      "commentary: The report is",
      `commentary: ${sourceText("status.provider.modelAttemptRetried", { provider: "OpenCode" })}`,
    ],
    status: "failed",
  },
  {
    steps: [
      "The report is",
      { sessionUpdate: "tool_call", toolCallId: "cut", title: "write", kind: "edit", status: "pending", rawInput: {} },
      { sessionUpdate: "session_info_update", _meta: { "opencode/retry": { attempt: 1 } } },
      "</arg_value></tool_call>",
    ],
    streamed: "The report is",
    shown: [
      "commentary: The report is",
      `commentary: ${sourceText("status.provider.modelAttemptRetried", { provider: "OpenCode" })}`,
    ],
    status: "failed",
  },
  {
    steps: [
      {
        sessionUpdate: "tool_call",
        toolCallId: "never",
        title: "write",
        kind: "edit",
        status: "pending",
        rawInput: {},
      },
      "</arg_value></tool_call>",
    ],
    streamed: "",
    shown: [],
    status: "failed",
  },
  {
    steps: [
      "The report is ready.",
      { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Check." } },
      "</tool_call>",
    ],
    streamed: "The report is ready.Check.</tool_call>",
    shown: ["commentary: Check.", "final_answer: The report is ready."],
  },
  { steps: inChunks(WHOLE_CALL, 3), streamed: "", shown: [], status: "failed" },
  { steps: inChunks("</arg_value></tool_call>", 3), streamed: "", shown: [], status: "failed" },
  {
    steps: [`${TOOL_NOTE}</tool_call>`, ...FINISHED_COMMAND, "</tool_call>"],
    streamed: `${TOOL_NOTE}</tool_call>`,
    shown: [`commentary: ${TOOL_NOTE}`],
  },
  {
    steps: ["</tool_call>", ...FINISHED_COMMAND, "Done."],
    streamed: "Done.",
    shown: ["final_answer: Done."],
  },
  ...[...NAMED_TAGS, ...UNCLEAR_CALLS].map((text) => ({
    steps: inChunks(text, 7),
    streamed: text.startsWith("<") ? "" : text,
    shown: [`final_answer: ${text}`],
  })),
];

const CHECK_THOUGHT: SessionUpdate = {
  sessionUpdate: "agent_thought_chunk",
  content: { type: "text", text: "Check." },
};
const FINISHED_PLAN: SessionUpdate = {
  sessionUpdate: "plan",
  entries: [{ content: "Check", status: "completed", priority: "low" }],
};
const SHORT_REPLY_TURNS: readonly ReplyTurn[] = [
  ...[".", ".....", "…", "—"].map((reply) => ({
    steps: [CHECK_THOUGHT, ...reply],
    streamed: `Check.${reply}`,
    shown: ["commentary: Check.", "commentary: "],
    status: "failed" as const,
    error: sourceText("error.provider.opencodeReasoningWithoutAnswer"),
  })),
  ...["......", "...Done", "OK", "42", "[]", "{}", "是", "✅"].map((reply) => ({
    steps: [CHECK_THOUGHT, ...reply],
    streamed: `Check.${reply}`,
    shown: ["commentary: Check.", `final_answer: ${reply}`],
  })),
  { steps: ["."], streamed: ".", shown: ["final_answer: ."] },
  {
    steps: [CHECK_THOUGHT, "."],
    streamed: "Check..",
    shown: ["commentary: Check.", "final_answer: ."],
    answerOptional: true,
  },
  ...[FINISHED_COMMAND, [FINISHED_PLAN]].map((work) => ({
    steps: [CHECK_THOUGHT, ...work, "."],
    streamed: "Check..",
    shown: ["commentary: Check.", "final_answer: ."],
  })),
];

const RETRIED_ATTEMPT: SessionUpdate = {
  sessionUpdate: "session_info_update",
  _meta: { "opencode/retry": { attempt: 1, error: { message: "The provider failed." } } },
};
const THINK_TAG_TURNS: readonly ReplyTurn[] = [
  {
    steps: ["\n<thi", "nking>Plan the", " reply.</thin", "king>\n", "\nClean answer."],
    streamed: "Plan the reply.Clean answer.",
    shown: ["commentary: Plan the reply.", "final_answer: Clean answer."],
  },
  {
    steps: [
      ...response("m-1", "<think>First plan.</think>First part."),
      ...response("m-2", "<think>Second plan.</think>Second part."),
    ],
    streamed: "First plan.First part.Second plan.\n\nSecond part.",
    shown: ["commentary: First plan.", "commentary: Second plan.", "final_answer: First part.\n\nSecond part."],
  },
  {
    steps: ["Use the <think> tag ", "like this."],
    streamed: "Use the <think> tag like this.",
    shown: ["final_answer: Use the <think> tag like this."],
  },
  {
    steps: ["<think>Never", " closed <"],
    streamed: "Never closed <",
    shown: ["commentary: Never closed <"],
    status: "failed",
  },
  {
    steps: [...response("m-1", "<think>Cut plan"), ...response("m-2", "Answer after the cut.")],
    streamed: "Cut planAnswer after the cut.",
    shown: ["commentary: Cut plan", "final_answer: Answer after the cut."],
  },
  {
    steps: [
      ...response("m-1", "<think>Partial"),
      RETRIED_ATTEMPT,
      ...response("m-2", "<think>Plan.</think>Full answer."),
    ],
    streamed: "PartialPlan.Full answer.",
    shown: ["commentary: ", "commentary: Plan.", "final_answer: Full answer."],
  },
];
const OPEN_THOUGHT = "Plan the escape of each backslash";

const FOLDER_SERVER = `
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method !== "initialize") return;
  const serverInfo = { name: process.cwd(), version: "1.0.0" };
  const result = { protocolVersion: params.protocolVersion, capabilities: {}, serverInfo };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
});
`;

interface LogEntry {
  event: string;
  sessionId?: string;
  model?: string | null;
  text?: string;
  configId?: string;
  value?: string;
}

interface DriverResult {
  provider: AgentProviderId;
  models: string[];
  turn: { reply: string; status: string | null };
  switched: { model: string; agentModel: string | null; status: string | null };
  cancel: { status: string | null; cancelSent: boolean; next: string | null };
  resume: { restored: boolean; status: string | null };
  toolsInAutoMode?: ToolAnswers[];
  missingSession: boolean;
  signInRequired: boolean | string;
  goalMarkers?: ShownReply[];
  inventedPrompts?: ShownReply[];
  textToolCalls?: ShownReply[];
  shortReplies?: ShownReply[];
  noUpdateCalls?: ShownReply[];
  thinkTags?: ShownReply[];
  mcpServers?: Record<string, McpServersResult>;
  busyFolder?: Record<string, BusyFolderResult>;
  contextReadings?: Record<string, ContextReadings>;
  missingGitBash?: Record<string, string>;
}

interface ContextReading {
  used: unknown;
  window: unknown;
  estimated: boolean;
}

type ContextReadings = Record<"reply" | "outgrown" | "compaction" | "replyWithWindow" | "nextReply", ContextReading[]>;

interface BusyFolderResult {
  ownCall: string;
  subagentCall: string;
  processes: number;
  restartsFor: { nothing: boolean; stoppedComputerUse: boolean; removedApp: boolean };
}

interface McpServersResult {
  given: Record<string, string>;
  drops: string[];
  startedInFolder: boolean;
  relayed: string[];
}

interface ToolAnswers {
  accept: string;
  decline: string;
}

interface ShownReply {
  streamed: string;
  shown: string[];
}

interface Report {
  passed: boolean;
  drivers: DriverResult[];
  notCovered: readonly string[];
  failure?: string;
}

const root = await mkdtemp(join(tmpdir(), "openbot-provider-conformance-e2e-"));
const report: Report = { passed: false, drivers: [], notCovered: NOT_COVERED };
const clients: AgentClient[] = [];

async function waitForEntry(log: string, match: (entry: LogEntry) => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await readJsonl<LogEntry>(log)).some(match)) {
    if (Date.now() > deadline) throw new Error("The fake agent did not log the expected request.");
    await new Promise((settle) => setTimeout(settle, 25));
  }
}

async function driverSetup(
  driver: DriverCase,
  name: string,
  env: Readonly<Record<string, string>>,
  mcp: Partial<ProviderClientContext> = {},
  command: string = driver.provider,
): Promise<{ open: () => AgentClient; agentModel: (raw: string) => string }> {
  const executable = join(root, name, "bin", command);
  await installFakeAgent(executable, "conformance", env);
  const provider = requireProviderDriver(driver.provider);
  let context: ProviderClientContext = { ...NO_PROVIDER_CREDENTIALS, ...mcp };
  let cli: AgentCliInfo = { executable, version: "99.0.0", source: "managed" };
  let agentModel = (raw: string) => raw;
  if (driver.provider === "acp") {
    const store = new CustomAgentStore({ path: join(root, name, "custom-agents.json"), cipher: xorCipher });
    await runCauseEffect(store.load());
    await runCauseEffect(
      store.save({ id: name, name, command: executable, args: ["acp"], env: [], usagePrompt: null }),
    );
    context = { ...NO_PROVIDER_CREDENTIALS, ...mcp, customAgents: () => store.configs() };
    cli = await runCauseEffect(provider.resolveCli());
    agentModel = (raw) => `${name}/${raw}`;
  }
  return {
    open: () => {
      const client = provider.createClient(cli, 20_000, context);
      clients.push(client);
      client.start();
      return client;
    },
    agentModel,
  };
}

async function shownReplies(
  client: AgentClient,
  thread: string,
  model: string,
  cases: readonly ReplyTurn[],
): Promise<ShownReply[]> {
  const turns: ShownReply[] = [];
  for (const { steps, status = "completed", error, answerOptional, ...expected } of cases) {
    const seen: ShownReply = { streamed: "", shown: [] };
    const unfinished = new Set<string | null>();
    const onNotification = ({ method, params }: AppServerNotification) => {
      if (method === "item/agentMessage/delta") seen.streamed += getString(params, "delta") ?? "";
      const item = getRecord(params, "item");
      if (getString(item, "type") !== "agentMessage") return;
      if (method === "item/started") unfinished.add(getString(item, "id"));
      if (method !== "item/completed") return;
      unfinished.delete(getString(item, "id"));
      seen.shown.push(`${getString(item, "phase")}: ${getString(item, "text")}`);
    };
    client.on("notification", onNotification);
    const turn = await runTurn(client, thread, {
      model,
      text: `send steps: ${JSON.stringify(steps)}`,
      ...(answerOptional ? { answerOptional } : {}),
    });
    client.off("notification", onNotification);
    assert.equal(turn.status, status, `Unexpected end of the turn for ${JSON.stringify(steps)}`);
    if (error !== undefined) assert.equal(turn.error, error, `Unexpected error for ${JSON.stringify(steps)}`);
    assert.deepEqual(seen, expected);
    if (steps.includes(MODEL_NOT_FOUND))
      assert.ok(
        turn.error?.startsWith(sourceText("error.provider.antigravityModelUnavailable", { detail: "" })),
        `antigravity: a missing model shows one Gemini message: ${turn.error}`,
      );
    assert.equal(unfinished.size, 0, "Each reply that starts also completes.");
    turns.push(seen);
  }
  return turns;
}

async function noUpdateCallTexts(driver: DriverCase): Promise<ShownReply[]> {
  const quiet = new Set<string>();
  const setup = await driverSetup(
    driver,
    "opencode-quiet-run",
    { FAKE_MISSING: driver.missing },
    { endsQuietWithCallText: (thread, _turn, answer) => quiet.has(thread) && isNoUpdateCallText(answer) },
  );
  const client = setup.open();
  const params = { cwd: join(root, "workspace"), model: "fake-beta" };
  const quietRun = await startThread(client, params);
  const chat = await startThread(client, params);
  quiet.add(quietRun);
  const inQuietRun = NO_UPDATE_CALLS.map((text) => ({
    steps: inChunks(text, 7),
    streamed: "",
    shown: [`final_answer: ${text}`],
  }));
  const inChat = NO_UPDATE_CALLS.map((text) => ({
    steps: inChunks(text, 7),
    streamed: "",
    shown: [],
    status: "failed" as const,
  }));
  const otherCall = { steps: inChunks(WHOLE_CALL, 7), streamed: "", shown: [], status: "failed" as const };
  return [
    ...(await shownReplies(client, quietRun, "fake-beta", [...inQuietRun, otherCall])),
    ...(await shownReplies(client, chat, "fake-beta", inChat)),
  ];
}

async function stoppedThought(client: AgentClient, thread: string, model: string): Promise<ShownReply> {
  const seen: ShownReply = { streamed: "", shown: [] };
  const { promise: thoughtShown, resolve: showThought } = Promise.withResolvers<void>();
  const onNotification = ({ method, params }: AppServerNotification) => {
    if (method === "item/agentMessage/delta") seen.streamed += getString(params, "delta") ?? "";
    if (seen.streamed === OPEN_THOUGHT) showThought();
    const item = getRecord(params, "item");
    if (method === "item/completed" && getString(item, "type") === "agentMessage")
      seen.shown.push(`${getString(item, "phase")}: ${getString(item, "text")}`);
  };
  client.on("notification", onNotification);
  const steps = inChunks(`<think>${OPEN_THOUGHT}`, 7);
  const turn = runTurn(client, thread, {
    model,
    text: `send steps and wait: ${JSON.stringify(steps)}`,
    timeoutMs: 20_000,
  });
  await Promise.race([thoughtShown, turn]);
  await runCauseEffect(client.request("turn/interrupt", { threadId: thread }, (value) => value));
  const { status } = await turn;
  client.off("notification", onNotification);
  assert.equal(status, "interrupted", "opencode: a turn that stops inside a thinking block ends as interrupted.");
  assert.deepEqual(
    seen,
    { streamed: OPEN_THOUGHT, shown: [`commentary: ${OPEN_THOUGHT}`] },
    "opencode: an open thinking block shows live and stays a thought after a stop.",
  );
  return seen;
}

async function customAgentMcpServers(driver: DriverCase, command: string): Promise<McpServersResult> {
  const folder = join(await realpath(root), `${command}-server`);
  await mkdir(folder);
  await writeFile(join(folder, "server.cjs"), FOLDER_SERVER);
  const server = (name: string, workingDirectory: string): McpServerConfig => ({
    id: name,
    name,
    transport: "stdio",
    enabled: true,
    command: process.execPath,
    args: ["./server.cjs"],
    env: [],
    envPassthrough: [],
    workingDirectory,
    url: "",
    headers: [],
  });
  const log = join(root, `${command}-mcp.jsonl`);
  const drops: McpServerDrop[] = [];
  const servers = [server("folder", folder), server("plain", "")];
  const setup = await driverSetup(
    driver,
    `${command}-mcp`,
    { FAKE_LOG: log, FAKE_MISSING: driver.missing },
    {
      mcpServers: () => servers,
      reportMcpDrops: (_provider, dropped) => drops.push(...dropped),
    },
    command,
  );
  const client = setup.open();
  const thread = await startThread(client, { cwd: join(root, "workspace"), model: setup.agentModel("fake-alpha") });
  const entries = (await readJsonl<LogEntry>(log)).filter((entry) => entry.event === "mcp");
  const result = {
    given: Object.fromEntries(entries.map((entry) => [entry.configId ?? "", entry.value ?? ""])),
    drops: drops.map((drop) => `${drop.name}: ${drop.reason}`),
    startedInFolder: entries.some((entry) => entry.configId === "folder" && entry.text?.includes(folder)),
    relayed: servers.filter((config) => client.relaysMcpServer?.(thread, config)).map((config) => config.name),
  };
  assert.deepEqual(
    result,
    { given: { folder: "http", plain: "stdio" }, drops: [], startedInFolder: true, relayed: ["folder"] },
    `${command}: a server with a working directory starts there, and one without it stays with the agent.`,
  );
  return result;
}

async function busyFolderCalls(version: string, processes: number): Promise<BusyFolderResult> {
  const name = `opencode-busy-folder-${version}`;
  const log = join(root, `${name}.jsonl`);
  const executable = join(root, name, "bin", "opencode");
  await installFakeAgent(executable, "opencode-session-calls", { FAKE_LOG: log, FAKE_VERSION: version });
  const app: McpServerConfig = {
    id: "app",
    name: "app",
    transport: "http",
    enabled: true,
    command: "",
    args: [],
    env: [],
    envPassthrough: [],
    workingDirectory: "",
    url: "https://app.example/mcp",
    headers: [],
  };
  const computerUse: McpServerConfig = {
    ...app,
    id: COMPUTER_USE_MCP_SERVER_ID,
    name: COMPUTER_USE_MCP_SERVER_NAME,
    url: "https://computer.example/mcp",
  };
  let apps = [app, computerUse];
  const client = requireProviderDriver("opencode").createClient({ executable, version, source: "managed" }, 20_000, {
    ...NO_PROVIDER_CREDENTIALS,
    mcpServers: () => apps,
  });
  clients.push(client);
  client.on("request", (request) => {
    if (request.method !== "item/tool/call") return;
    const text = `caller=${getString(request.params, "threadId")};`;
    client.respond(request.id, { success: true, contentItems: [{ type: "inputText", text }] });
  });
  client.start();
  const whoami = { type: "function", name: "whoami", inputSchema: { type: "object", properties: {} } };
  const dynamicTools = [{ type: "namespace", name: "openbot", tools: [whoami] }];
  const params = { cwd: join(root, "workspace"), model: "opencode/fake-model", dynamicTools, computerUse: false };
  const calling = await startThread(client, params);
  const busy = await startThread(client, params);
  const held = runTurn(client, busy, { text: "hold" });
  await waitForEntry(log, (entry) => entry.event === "held");
  const caller = async (text: string) => {
    const { reply } = await runTurn(client, calling, { text });
    return reply.includes(`caller=${calling};`) ? "calling chat" : reply;
  };
  await startThread(client, { ...params, computerUse: true });
  const restartsWith = (left: McpServerConfig[]) => {
    apps = left;
    return client.holdsRetiredMcpServers?.() === true;
  };
  const restartsFor = {
    nothing: restartsWith([app, computerUse]),
    stoppedComputerUse: restartsWith([app]),
    removedApp: restartsWith([]),
  };
  const result = {
    ownCall: await caller("call"),
    subagentCall: await caller("call from a subagent"),
    processes: new Set([calling, busy].map((id) => id.split("_")[1])).size,
    restartsFor,
  };
  await runCauseEffect(client.request("turn/interrupt", { threadId: busy }, (value) => value));
  await held;
  assert.deepEqual(
    result,
    {
      ownCall: "calling chat",
      subagentCall: "calling chat",
      processes,
      restartsFor: { nothing: false, stoppedComputerUse: false, removedApp: true },
    },
    `opencode ${version}: a call goes to the chat that made it, and only a removed app restarts the provider.`,
  );
  return result;
}

async function contextReadings(version: string): Promise<ContextReadings> {
  const name = `opencode-context-${version}`;
  const executable = join(root, name, "bin", "opencode");
  await installFakeAgent(executable, "opencode-session-calls", { FAKE_VERSION: version });
  const client = requireProviderDriver("opencode").createClient(
    { executable, version, source: "managed" },
    20_000,
    NO_PROVIDER_CREDENTIALS,
  );
  clients.push(client);
  const readings: ContextReading[] = [];
  client.on("notification", ({ method, params }) => {
    if (method !== "thread/tokenUsage/updated") return;
    const usage = getRecord(params, "tokenUsage");
    readings.push({
      used: getRecord(usage, "last")?.totalTokens,
      window: usage?.modelContextWindow,
      estimated: usage?.estimated === true,
    });
  });
  client.start();
  const thread = await startThread(client, { cwd: join(root, "workspace"), model: "opencode/fake-model" });
  const after = async (text: string) => {
    await runTurn(client, thread, { text });
    return readings.splice(0);
  };
  const reply = await after("count tokens");
  const outgrown = await after("count tokens, too many");
  const compacted = new Promise<void>((done) => {
    client.on("notification", ({ method }) => method === "turn/completed" && done());
  });
  await runCauseEffect(client.request("thread/compact/start", { threadId: thread }, (value) => value));
  await compacted;
  const compaction = readings.splice(0);
  const result = {
    reply,
    outgrown,
    compaction,
    replyWithWindow: await after("count tokens with a window"),
    nextReply: await after("count tokens"),
  };
  const estimate = { used: 1_000, window: 200_000, estimated: true };
  assert.deepEqual(
    result,
    {
      reply: version.startsWith("1.") ? [estimate] : [],
      outgrown: version.startsWith("1.") ? [{ ...estimate, used: null }] : [],
      compaction: [],
      replyWithWindow: [{ used: 500, window: 8_000, estimated: false }],
      nextReply: [],
    },
    `opencode ${version}: a reply with no context reading gives an estimate only on OpenCode 1, never after a real one.`,
  );
  return result;
}

async function toolAnswers(client: AgentClient, thread: string, model: string): Promise<ToolAnswers> {
  const answer = async (decision: "accept" | "decline") => {
    const onRequest = (request: AppServerRequest) => client.respond(request.id, { decision });
    client.on("request", onRequest);
    const turn = await runTurn(client, thread, { model, text: "use tool" });
    client.off("request", onRequest);
    return turn.reply;
  };
  const answers = { accept: await answer("accept"), decline: await answer("decline") };
  assert.match(answers.accept, /tool allowed/, "grok: Auto mode does not block a tool that OpenBot allows.");
  assert.match(answers.decline, /tool declined/, "grok: Auto mode does not run a tool that OpenBot declines.");
  return answers;
}

async function missingGitBashText(driver: DriverCase, ending: "crash" | "reply"): Promise<string> {
  const { open } = await driverSetup(driver, `${driver.provider}-no-git-bash-${ending}`, {
    FAKE_MISSING_GIT_BASH: ending,
  });
  const text = await runCauseEffect(open().request("initialize", {}, (value) => value)).then(
    () => "started",
    (error: unknown) => {
      if (error instanceof AgentProcessExitError)
        return knownProcessExitText(error, (detail) => detail) ?? error.message;
      return error instanceof Error ? error.message : String(error);
    },
  );
  assert.equal(
    text,
    sourceText("error.provider.kimiNeedsGit"),
    `${driver.provider}: a start without Git Bash (${ending}) names Git for Windows.`,
  );
  return text;
}

async function withKimiWithoutGitBash(
  name: string,
  check: (kimi: {
    providers: ProviderRuntime;
    row: () => AgentProviderStatus | undefined;
    installGitBash: () => Promise<void>;
  }) => Promise<string>,
): Promise<string> {
  const home = join(root, name);
  const gitBash = join(home, "bash.exe");
  const executable = join(home, "bin", "kimi");
  await installFakeAgent(executable, "conformance", {
    FAKE_MISSING_GIT_BASH: "crash",
    FAKE_GIT_BASH_FILE: gitBash,
  });
  process.env.KIMI_CODE_HOME = join(home, "kimi-code");
  const store = new AgentStore(join(home, "profile"), home, new OpenBotDatabase(join(home, "profile")));
  const providers = new ProviderRuntime({
    offProviders: BUILT_IN_PROVIDER_DRIVERS.map((builtIn) => builtIn.id).filter((id) => id !== "kimi"),
    conversation: new ConversationRuntime(
      store,
      () => undefined,
      () => store.list(),
    ),
    hooks: {
      bindClient: () => undefined,
      onProvidersReady: () => Effect.void,
      onProviderLost: () => undefined,
      onClientStopped: () => Effect.void,
      isStopping: () => false,
      isProviderBusy: () => false,
      isAgentBusy: () => false,
      isProviderAssigned: () => true,
      onAgentClientLost: () => Effect.void,
      sharedRoot: () => join(home, "shared"),
      onProviderResumed: () => undefined,
      onProviderActivated: () => Effect.void,
      captureConfigRevision: () => 0,
    },
    emit: () => undefined,
    emitError: () => undefined,
    requestTimeoutMs: 20_000,
    preferredProvider: "kimi",
    clientFactory: null,
    bundledExecutables: { kimi: executable },
    credentials: { ...NO_PROVIDER_CREDENTIALS, providerTempDirectory: join(home, "temp") },
    redactMcp: (text) => text,
  });
  const row = () => providers.status().providers?.find((candidate) => candidate.id === "kimi");
  try {
    return await check({ providers, row, installGitBash: () => writeFile(gitBash, "") });
  } finally {
    for (const client of await runCauseEffect(providers.dispose())) await runCauseEffect(client.stop());
    delete process.env.KIMI_CODE_HOME;
  }
}

function failedKimiConnect(earlierStart: boolean): Promise<string> {
  return withKimiWithoutGitBash(
    `kimi-connect-${earlierStart ? "after-start" : "first"}`,
    async ({ providers, row }) => {
      if (earlierStart) await runCauseEffect(Effect.result(providers.refreshProvider("kimi")));
      const connect = await runCauseEffect(Effect.result(providers.connectProvider("kimi", () => Promise.resolve())));
      assert.equal(Result.isSuccess(connect), true, "kimi: the sign-in starts.");
      const deadline = Date.now() + 20_000;
      while (row()?.state !== "error" || row()?.connectionState) {
        if (Date.now() > deadline) throw new Error("The Kimi sign-in did not end.");
        await new Promise((settle) => setTimeout(settle, 25));
      }
      const { state, message, lastError } = row() ?? {};
      const reason = sourceText("error.provider.kimiNeedsGit");
      assert.deepEqual(
        { state, message, lastError },
        { state: "error", message: reason, lastError: reason },
        `kimi: a Connect without Git Bash shows the reason, not a line of the crash (earlier start: ${earlierStart}).`,
      );
      return reason;
    },
  );
}

function kimiMessagesAfterGitInstall(): Promise<string> {
  return withKimiWithoutGitBash("kimi-messages", async ({ providers, row, installGitBash }) => {
    const reason = sourceText("error.provider.kimiNeedsGit");
    for (const message of [1, 2, 3, 4]) {
      const refused = await runCauseEffect(Effect.result(providers.ensureProvider("kimi")));
      assert.equal(Result.isFailure(refused), true, `kimi: message ${message} without Git Bash fails.`);
      assert.equal(row()?.message, reason, `kimi: message ${message} without Git Bash names Git for Windows.`);
    }
    await installGitBash();
    const sent = await runCauseEffect(Effect.result(providers.ensureProvider("kimi")));
    assert.equal(Result.isSuccess(sent), true, "kimi: the next message starts Kimi after Git Bash is installed.");
    assert.equal(row()?.state, "available", "kimi: Kimi is ready after Git Bash is installed.");
    return "available";
  });
}

async function conform(driver: DriverCase): Promise<DriverResult> {
  const name = `${driver.provider}-agent`;
  const log = join(root, `${driver.provider}.jsonl`);
  const workspace = join(root, "workspace");
  const setup = await driverSetup(driver, name, {
    FAKE_LOG: log,
    FAKE_MISSING: driver.missing,
    ...(driver.modelSet ? { FAKE_MODEL_SET: driver.modelSet } : {}),
    ...(driver.autoMode ? { FAKE_AUTO_MODE: "1" } : {}),
  });
  const label = driver.provider;

  let client = setup.open();
  const listed = await runCauseEffect(client.request("model/list", {}, decodeModelListResponse));
  const models = listed.data.flatMap((model) => model.model ?? []);
  const alpha = setup.agentModel("fake-alpha");
  const beta = setup.agentModel("fake-beta");
  assert.ok(models.includes(alpha) && models.includes(beta), `${label}: model/list gives the agent's models.`);

  const thread = await startThread(client, { cwd: workspace, model: alpha });
  const request = await referenceRequest(client);
  const turn = await runTurn(client, thread, { model: alpha, ...request });
  assert.equal(turn.error, null, `${label}: the turn succeeds.`);
  assert.equal(turn.status, "completed", `${label}: the turn completes.`);
  assert.match(turn.reply, /ok fake-alpha/, `${label}: the reply reaches the client.`);

  const switchedTurn = await runTurn(client, thread, { model: beta });
  const prompts = (await readJsonl<LogEntry>(log)).filter((entry) => entry.event === "prompt");
  const received = prompts.at(-2)?.text;
  assert.ok(received?.includes(request.openBotApiReference) && received.includes(request.text), label);
  assert.equal(prompts.at(-1)?.text?.includes("<openbot_api_reference>"), false, label);
  const switched = { model: beta, agentModel: prompts.at(-1)?.model ?? null, status: switchedTurn.status };
  assert.equal(switchedTurn.error, null, `${label}: the turn on the other model succeeds.`);
  assert.equal(switched.status, "completed", `${label}: the turn on the other model completes.`);
  assert.equal(switched.agentModel, "fake-beta", `${label}: the agent runs the selected model.`);

  if (driver.provider === "acp") {
    const missingModel = await runTurn(client, thread, { model: beta, text: "missing model" });
    assert.equal(missingModel.status, "failed", `${label}: a missing model fails the turn.`);
    assert.match(
      missingModel.error ?? "",
      /^.+ could not find the model Fake Beta\. Choose another model for this agent, .+\nmodel 'fake-beta' not found$/u,
      `${label}: a missing model shows a plain message with the reason.`,
    );
  }

  const antigravity = driver.provider === "antigravity";
  const goalMarkers = antigravity ? await shownReplies(client, thread, beta, GOAL_MARKER_TURNS) : undefined;
  const inventedPrompts = antigravity ? await shownReplies(client, thread, beta, INVENTED_PROMPT_TURNS) : undefined;

  const textToolCalls =
    driver.provider === "opencode" ? await shownReplies(client, thread, beta, TEXT_TOOL_CALL_TURNS) : undefined;

  const shortReplies =
    driver.provider === "opencode" ? await shownReplies(client, thread, beta, SHORT_REPLY_TURNS) : undefined;

  const noUpdateCalls = driver.provider === "opencode" ? await noUpdateCallTexts(driver) : undefined;

  const thinkTags =
    driver.provider === "opencode"
      ? [...(await shownReplies(client, thread, beta, THINK_TAG_TURNS)), await stoppedThought(client, thread, beta)]
      : undefined;

  const toolsInAutoMode = driver.autoMode ? [await toolAnswers(client, thread, beta)] : undefined;

  const waiting = runTurn(client, thread, { model: beta, text: "wait" });
  await waitForEntry(log, (entry) => entry.event === "prompt" && entry.text?.trim() === "wait");
  await runCauseEffect(client.request("turn/interrupt", { threadId: thread }, (value) => value));
  const cancelled = await waiting;
  const cancelSent = await waitForEntry(log, (entry) => entry.event === "cancel").then(
    () => true,
    () => false,
  );
  const next = await runTurn(client, thread, { model: beta });
  const cancel = { status: cancelled.status, cancelSent, next: next.status };
  assert.equal(cancel.status, "interrupted", `${label}: a cancelled turn ends as interrupted.`);
  assert.equal(cancel.cancelSent, true, `${label}: the agent gets session/cancel.`);
  assert.equal(cancel.next, "completed", `${label}: a turn after the cancel completes.`);

  await runCauseEffect(client.stop());
  client = setup.open();
  await runCauseEffect(client.request("thread/resume", { threadId: thread, cwd: workspace, model: beta }, (v) => v));
  const restoredTurn = await runTurn(client, thread, { model: beta });
  const sessionId = thread.split(":").at(-1);
  const resume = {
    restored: (await readJsonl<LogEntry>(log)).some(
      (entry) => (entry.event === "session/load" || entry.event === "session/resume") && entry.sessionId === sessionId,
    ),
    status: restoredTurn.status,
  };
  assert.equal(resume.restored, true, `${label}: the new process restores the session.`);
  assert.equal(resume.status, "completed", `${label}: a turn on the restored session completes.`);

  toolsInAutoMode?.push(await toolAnswers(client, thread, beta));

  const gone = thread.replace(/[^:]+$/u, "gone-1");
  const missingSession = await runCauseEffect(
    client.request("thread/resume", { threadId: gone, cwd: workspace, model: beta }, (v) => v),
  ).then(
    () => false,
    (error: unknown) => isMissingProviderSessionError(error, driver.provider),
  );
  assert.equal(missingSession, true, `${label}: the agent's missing-session error is a missing session.`);

  let signInRequired: boolean | string = driver.noSignIn ?? false;
  if (!driver.noSignIn) {
    const signedIn = await runCauseEffect(client.request("account/read", {}, decodeAccountReadResult));
    assert.notEqual(signedIn.account, null, `${label}: a signed-in agent has an account.`);
    const signedOut = (
      await driverSetup(driver, `${name}-signed-out`, { FAKE_SIGNED_OUT: "1", FAKE_MISSING: driver.missing })
    ).open();
    await runCauseEffect(signedOut.request("initialize", {}, (value) => value));
    const account = await runCauseEffect(signedOut.request("account/read", {}, decodeAccountReadResult));
    signInRequired = account.account === null;
    assert.equal(signInRequired, true, `${label}: a signed-out agent has no account.`);
  }

  const mcpServers =
    driver.provider === "acp"
      ? { acp: await customAgentMcpServers(driver, "acp"), omp: await customAgentMcpServers(driver, "omp") }
      : undefined;

  const busyFolder =
    driver.provider === "opencode"
      ? { "1.19.6": await busyFolderCalls("1.19.6", 2), "2.4.5": await busyFolderCalls("2.4.5", 1) }
      : undefined;

  const context =
    driver.provider === "opencode"
      ? { "1.19.6": await contextReadings("1.19.6"), "2.4.5": await contextReadings("2.4.5") }
      : undefined;

  const missingGitBash =
    driver.provider === "kimi"
      ? {
          crash: await missingGitBashText(driver, "crash"),
          reply: await missingGitBashText(driver, "reply"),
          firstConnect: await failedKimiConnect(false),
          connectAfterStart: await failedKimiConnect(true),
          messageAfterGitInstall: await kimiMessagesAfterGitInstall(),
        }
      : undefined;

  return {
    provider: driver.provider,
    models,
    turn: { reply: turn.reply, status: turn.status },
    switched,
    cancel,
    resume,
    ...(toolsInAutoMode ? { toolsInAutoMode } : {}),
    missingSession,
    signInRequired,
    ...(goalMarkers ? { goalMarkers } : {}),
    ...(inventedPrompts ? { inventedPrompts } : {}),
    ...(textToolCalls ? { textToolCalls } : {}),
    ...(shortReplies ? { shortReplies } : {}),
    ...(noUpdateCalls ? { noUpdateCalls } : {}),
    ...(thinkTags ? { thinkTags } : {}),
    ...(mcpServers ? { mcpServers } : {}),
    ...(busyFolder ? { busyFolder } : {}),
    ...(context ? { contextReadings: context } : {}),
    ...(missingGitBash ? { missingGitBash } : {}),
  };
}

try {
  const listed: readonly string[] = [...DRIVERS.map((driver) => driver.provider), ...NOT_COVERED];
  assert.deepEqual(
    [...listed].sort(),
    [...AGENT_PROVIDERS].sort(),
    "Each provider is a conformance case or is in NOT_COVERED, once.",
  );
  await mkdir(join(root, "workspace"));
  for (const driver of DRIVERS) {
    report.drivers.push(await conform(driver));
    await stopClients(clients.splice(0));
  }
  report.passed = true;
} catch (error) {
  report.failure = error instanceof Error ? error.message : String(error);
  throw error;
} finally {
  await stopClients(clients);
  await rm(root, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
