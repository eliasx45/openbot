import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/queue";

export const messages = {
  "queue.label": "Fila de mensagens",
  "queue.moved": "Mensagem na fila movida para a posição {position} de {total}.",
  "queue.attachment": "Anexo",
  "queue.hold.named": "Aguardando - {name} está trabalhando em {channel}",
  "queue.hold.unnamed": "Aguardando - este agente está trabalhando em {channel}",
  "queue.hold.providerRestart": "Aguardando - {provider} reinicia quando as tarefas em execução terminarem",
  "queue.hold.signIn": "Aguardando – {provider} precisa de login",
  "queue.item.label": "Mensagem na fila {position}: {preview}",
  "queue.item.labelEditing": "Mensagem na fila {position}, em edição: {preview}",
  "queue.item.editing": "Editando",
  "queue.item.steerLabel": "Orientar com a mensagem na fila {position}",
  "queue.item.steerTooltip": "Orientar com a mensagem",
  "queue.item.steer": "Orientar",
  "queue.item.sendNowLabel": "Parar o agente e enviar agora a mensagem na fila {position}",
  "queue.item.sendNowTooltip": "Parar o agente e enviar esta mensagem agora",
  "queue.item.sendNow": "Enviar agora",
  "queue.item.afterTurn.providerUnsupported": "Não dá para orientar: envia após este turno",
  "queue.item.afterTurn.steerFailed": "Orientação recusada: envia após este turno",
  "queue.item.afterTurn.routineRun": "Rotina em execução: envia depois",
  "queue.item.afterTurn.agentRequest": "Pedido de agente em execução: envia depois",
  "queue.item.steerFallback.providerUnsupported":
    "Este modelo não aceita mensagens no meio de um turno, então ela é enviada assim que o turno atual terminar.",
  "queue.item.steerFallback.steerFailed":
    "O agente não aceitou a mensagem no meio do turno, então ela é enviada assim que o turno atual terminar. Clique em Orientar para tentar de novo.",
  "queue.item.steerFallback.routineRun":
    "Uma rotina está em execução, então a mensagem é enviada assim que ela terminar.",
  "queue.item.steerFallback.agentRequest":
    "O pedido de outro agente está em execução, então a mensagem é enviada assim que ele terminar.",
  "queue.item.runAsTask": "Executar em novo tópico",
  "queue.item.runAsTaskLabel": "Executar a mensagem na fila {position} em um novo tópico",
  "queue.item.deleteLabel": "Excluir mensagem na fila {position}",
  "queue.item.deleteTooltip": "Excluir mensagem",
  "queue.item.editLabel": "Editar mensagem na fila {position}",
  "queue.item.editTooltip": "Editar mensagem",
  "queue.deleteHeld.title": "Excluir mensagem na fila?",
  "queue.deleteHeld.body": "Outro dispositivo está editando esta mensagem. O agente não vai recebê-la.",
  "queue.deleteHeld.keep": "Manter",
} as const satisfies PartialTranslation<typeof source>;
