import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/queue";

export const messages = {
  "queue.label": "Очередь сообщений",
  "queue.moved": "Сообщение из очереди перемещено на позицию {position} из {total}.",
  "queue.attachment": "Вложение",
  "queue.hold.named": "Ожидание — {name} работает в канале {channel}",
  "queue.hold.unnamed": "Ожидание — этот агент работает в канале {channel}",
  "queue.hold.providerRestart": "Ожидание — {provider} перезапустится после завершения текущих задач",
  "queue.hold.signIn": "Ожидание — нужно войти в {provider}",
  "queue.item.label": "Сообщение в очереди {position}: {preview}",
  "queue.item.labelEditing": "Сообщение в очереди {position}, редактируется: {preview}",
  "queue.item.editing": "Редактируется",
  "queue.item.steerLabel": "Направить сообщение в очереди {position}",
  "queue.item.steerTooltip": "Направить сообщение",
  "queue.item.steer": "Направить",
  "queue.item.sendNowLabel": "Остановить агента и отправить сейчас сообщение {position} из очереди",
  "queue.item.sendNowTooltip": "Остановить агента и отправить это сообщение сейчас",
  "queue.item.sendNow": "Отправить сейчас",
  "queue.item.afterTurn.providerUnsupported": "Нельзя направить: отправится после этого хода",
  "queue.item.afterTurn.steerFailed": "Направление отклонено: отправится после этого хода",
  "queue.item.afterTurn.routineRun": "Идёт рутина: отправится после неё",
  "queue.item.afterTurn.agentRequest": "Идёт запрос агента: отправится после него",
  "queue.item.steerFallback.providerUnsupported":
    "Эта модель не принимает сообщения посреди хода, поэтому оно отправится сразу после текущего хода.",
  "queue.item.steerFallback.steerFailed":
    "Агент не принял сообщение посреди хода, поэтому оно отправится сразу после текущего хода. Нажмите «Направить», чтобы попробовать снова.",
  "queue.item.steerFallback.routineRun": "Сейчас выполняется рутина, поэтому сообщение отправится сразу после неё.",
  "queue.item.steerFallback.agentRequest":
    "Сейчас выполняется запрос другого агента, поэтому сообщение отправится сразу после него.",
  "queue.item.runAsTask": "Запустить в новой ветке",
  "queue.item.runAsTaskLabel": "Запустить сообщение в очереди {position} в новой ветке",
  "queue.item.deleteLabel": "Удалить сообщение в очереди {position}",
  "queue.item.deleteTooltip": "Удалить сообщение",
  "queue.item.editLabel": "Изменить сообщение в очереди {position}",
  "queue.item.editTooltip": "Изменить сообщение",
  "queue.deleteHeld.title": "Удалить сообщение из очереди?",
  "queue.deleteHeld.body": "Это сообщение редактируется на другом устройстве. Агент его не получит.",
  "queue.deleteHeld.keep": "Оставить",
} as const satisfies PartialTranslation<typeof source>;
