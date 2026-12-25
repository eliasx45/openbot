import { chatVisualReply } from "@openbot/contracts/chat-visual";
import {
  AGENT_FILES_ITEM_TYPE,
  answersAboveOlderFiles,
  filesBelowAnswers,
  type TurnFileRow,
} from "@openbot/contracts/turn-file-rows";
import type { AgentMessage } from "../../data";

const NO_ANSWERS: ReadonlyMap<string, AgentMessage> = new Map();

function isFilesRow(row: AgentMessage): boolean {
  return row.itemType === AGENT_FILES_ITEM_TYPE && row.author === "agent" && !row.body.trim();
}

function isAnswerRow(row: AgentMessage): boolean {
  return (
    row.author === "agent" &&
    (row.kind === undefined || row.kind === "text") &&
    row.itemType !== "commentary" &&
    row.actionMarker === undefined &&
    row.imageGeneration === undefined &&
    row.videoGeneration === undefined &&
    chatVisualReply(row) === null &&
    (row.streaming === true || row.body.trim().length > 0)
  );
}

function rowRole(row: AgentMessage): TurnFileRow["role"] {
  if (row.author === "you" || row.exchange?.direction === "incoming" || row.questionPrompt || row.routine)
    return "boundary";
  if (isFilesRow(row)) return "files";
  return isAnswerRow(row) ? "answer" : "other";
}

function readRow(row: AgentMessage): TurnFileRow {
  return { role: rowRole(row), turnId: row.turnId, createdAt: row.createdAt };
}

export function placeFilesBelowAnswers(rows: AgentMessage[]): AgentMessage[] {
  return rows.some(isFilesRow) ? filesBelowAnswers(rows, readRow) : rows;
}

export function answersAbovePlacedFiles(rows: readonly AgentMessage[]): ReadonlyMap<string, AgentMessage> {
  return rows.some(isFilesRow) ? answersAboveOlderFiles(rows, readRow) : NO_ANSWERS;
}
