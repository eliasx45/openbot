import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/queue";

export const messages = {
  "queue.label": "Coda dei messaggi",
  "queue.moved": "Messaggio in coda spostato alla posizione {position} di {total}.",
  "queue.attachment": "Allegato",
  "queue.hold.named": "In attesa - {name} sta lavorando in {channel}",
  "queue.hold.unnamed": "In attesa - questo agente sta lavorando in {channel}",
  "queue.hold.providerRestart": "In attesa - {provider} si riavvia quando le attività in corso sono finite",
  "queue.hold.signIn": "In attesa: {provider} richiede l’accesso",
  "queue.item.label": "Messaggio in coda {position}: {preview}",
  "queue.item.labelEditing": "Messaggio in coda {position}, in modifica: {preview}",
  "queue.item.editing": "In modifica",
  "queue.item.steerLabel": "Indirizza il messaggio in coda {position}",
  "queue.item.steerTooltip": "Indirizza il messaggio",
  "queue.item.steer": "Indirizza",
  "queue.item.sendNowLabel": "Ferma l’agente e invia ora il messaggio in coda {position}",
  "queue.item.sendNowTooltip": "Ferma l’agente e invia ora questo messaggio",
  "queue.item.sendNow": "Invia ora",
  "queue.item.afterTurn.providerUnsupported": "Impossibile indirizzare: inviato dopo questo turno",
  "queue.item.afterTurn.steerFailed": "Indirizzamento rifiutato: inviato dopo questo turno",
  "queue.item.afterTurn.routineRun": "Routine in corso: inviato dopo",
  "queue.item.afterTurn.agentRequest": "Richiesta di un agente in corso: inviato dopo",
  "queue.item.steerFallback.providerUnsupported":
    "Questo modello non può ricevere un messaggio a metà turno, quindi viene inviato appena termina il turno attuale.",
  "queue.item.steerFallback.steerFailed":
    "L'agente non ha accettato il messaggio a metà turno, quindi viene inviato appena termina il turno attuale. Fai clic su Indirizza per riprovare.",
  "queue.item.steerFallback.routineRun": "È in corso una routine, quindi il messaggio viene inviato appena termina.",
  "queue.item.steerFallback.agentRequest":
    "È in corso la richiesta di un altro agente, quindi il messaggio viene inviato appena termina.",
  "queue.item.runAsTask": "Esegui in un nuovo thread",
  "queue.item.runAsTaskLabel": "Esegui il messaggio in coda {position} in un nuovo thread",
  "queue.item.deleteLabel": "Elimina il messaggio in coda {position}",
  "queue.item.deleteTooltip": "Elimina messaggio",
  "queue.item.editLabel": "Modifica il messaggio in coda {position}",
  "queue.item.editTooltip": "Modifica messaggio",
  "queue.deleteHeld.title": "Eliminare il messaggio in coda?",
  "queue.deleteHeld.body": "Un altro dispositivo sta modificando questo messaggio. L'agente non lo riceverà.",
  "queue.deleteHeld.keep": "Mantieni",
} as const satisfies PartialTranslation<typeof source>;
