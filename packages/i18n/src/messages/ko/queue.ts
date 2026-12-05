import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/queue";

export const messages = {
  "queue.label": "메시지 대기열",
  "queue.moved": "대기 중인 메시지를 {total}개 중 {position}번째로 옮겼어요.",
  "queue.attachment": "첨부 파일",
  "queue.hold.named": "대기 중 - {name}이(가) {channel}에서 작업 중이에요",
  "queue.hold.unnamed": "대기 중 - 이 에이전트가 {channel}에서 작업 중이에요",
  "queue.hold.providerRestart": "대기 중 - 실행 중인 작업이 끝나면 {provider}이(가) 다시 시작돼요",
  "queue.hold.signIn": "대기 중 - {provider} 로그인이 필요합니다",
  "queue.item.label": "대기 중인 메시지 {position}: {preview}",
  "queue.item.labelEditing": "대기 중인 메시지 {position}, 편집 중: {preview}",
  "queue.item.editing": "편집 중",
  "queue.item.steerLabel": "대기 중인 메시지 {position}에 방향 지시",
  "queue.item.steerTooltip": "메시지로 방향 지시",
  "queue.item.steer": "방향 지시",
  "queue.item.sendNowLabel": "에이전트를 멈추고 대기 중인 메시지 {position}을(를) 지금 보내기",
  "queue.item.sendNowTooltip": "에이전트를 멈추고 이 메시지를 지금 보내기",
  "queue.item.sendNow": "지금 보내기",
  "queue.item.afterTurn.providerUnsupported": "방향 지시 불가: 이번 턴 후에 전송",
  "queue.item.afterTurn.steerFailed": "방향 지시 거부됨: 이번 턴 후에 전송",
  "queue.item.afterTurn.routineRun": "루틴 실행 중: 끝난 후 전송",
  "queue.item.afterTurn.agentRequest": "에이전트 요청 실행 중: 끝난 후 전송",
  "queue.item.steerFallback.providerUnsupported":
    "이 모델은 턴 중간에 메시지를 받을 수 없어서, 현재 턴이 끝나면 바로 전송됩니다.",
  "queue.item.steerFallback.steerFailed":
    "에이전트가 턴 중간에 메시지를 받지 않아서, 현재 턴이 끝나면 바로 전송됩니다. 다시 시도하려면 방향 지시를 클릭하세요.",
  "queue.item.steerFallback.routineRun": "지금 루틴이 실행 중이라서, 끝나면 바로 메시지가 전송됩니다.",
  "queue.item.steerFallback.agentRequest":
    "지금 다른 에이전트의 요청이 실행 중이라서, 끝나면 바로 메시지가 전송됩니다.",
  "queue.item.runAsTask": "새 스레드에서 실행",
  "queue.item.runAsTaskLabel": "대기 중인 메시지 {position}을(를) 새 스레드에서 실행",
  "queue.item.deleteLabel": "대기 중인 메시지 {position} 삭제",
  "queue.item.deleteTooltip": "메시지 삭제",
  "queue.item.editLabel": "대기 중인 메시지 {position} 편집",
  "queue.item.editTooltip": "메시지 편집",
  "queue.deleteHeld.title": "대기 중인 메시지를 삭제할까요?",
  "queue.deleteHeld.body": "다른 기기에서 이 메시지를 편집하고 있어요. 에이전트가 이 메시지를 받지 못해요.",
  "queue.deleteHeld.keep": "유지",
} as const satisfies PartialTranslation<typeof source>;
