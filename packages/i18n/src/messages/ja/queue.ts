import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/queue";

export const messages = {
  "queue.label": "メッセージキュー",
  "queue.moved": "キューのメッセージを {total} 件中 {position} 番目に移動しました。",
  "queue.attachment": "添付ファイル",
  "queue.hold.named": "待機中 - {name} は {channel} で作業しています",
  "queue.hold.unnamed": "待機中 - このエージェントは {channel} で作業しています",
  "queue.hold.providerRestart": "待機中 - {provider} は実行中のタスクが終わると再起動します",
  "queue.hold.signIn": "待機中 - {provider} へのサインインが必要です",
  "queue.item.label": "キューのメッセージ {position}: {preview}",
  "queue.item.labelEditing": "キューのメッセージ {position}、編集中: {preview}",
  "queue.item.editing": "編集中",
  "queue.item.steerLabel": "キューのメッセージ {position} で方向を修正",
  "queue.item.steerTooltip": "メッセージで方向を修正",
  "queue.item.steer": "方向を修正",
  "queue.item.sendNowLabel": "エージェントを停止して、キューのメッセージ {position} を今すぐ送信",
  "queue.item.sendNowTooltip": "エージェントを停止して、このメッセージを今すぐ送信",
  "queue.item.sendNow": "今すぐ送信",
  "queue.item.afterTurn.providerUnsupported": "方向を修正できません: このターンの後に送信",
  "queue.item.afterTurn.steerFailed": "方向の修正が拒否されました: このターンの後に送信",
  "queue.item.afterTurn.routineRun": "ルーティン実行中: 終了後に送信",
  "queue.item.afterTurn.agentRequest": "エージェントの依頼を実行中: 終了後に送信",
  "queue.item.steerFallback.providerUnsupported":
    "このモデルはターンの途中でメッセージを受け取れないため、現在のターンが終わるとすぐに送信されます。",
  "queue.item.steerFallback.steerFailed":
    "エージェントがターンの途中でメッセージを受け取らなかったため、現在のターンが終わるとすぐに送信されます。もう一度試すには「方向を修正」をクリックしてください。",
  "queue.item.steerFallback.routineRun": "現在ルーティンを実行中のため、終了するとすぐにメッセージが送信されます。",
  "queue.item.steerFallback.agentRequest":
    "現在別のエージェントの依頼を実行中のため、終了するとすぐにメッセージが送信されます。",
  "queue.item.runAsTask": "新しいスレッドで実行",
  "queue.item.runAsTaskLabel": "キューのメッセージ {position} を新しいスレッドで実行",
  "queue.item.deleteLabel": "キューのメッセージ {position} を削除",
  "queue.item.deleteTooltip": "メッセージを削除",
  "queue.item.editLabel": "キューのメッセージ {position} を編集",
  "queue.item.editTooltip": "メッセージを編集",
  "queue.deleteHeld.title": "キューのメッセージを削除しますか？",
  "queue.deleteHeld.body":
    "別のデバイスがこのメッセージを編集しています。エージェントはこのメッセージを受け取りません。",
  "queue.deleteHeld.keep": "残す",
} as const satisfies PartialTranslation<typeof source>;
