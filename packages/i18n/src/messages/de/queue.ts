import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/queue";

export const messages = {
  "queue.label": "Nachrichtenwarteschlange",
  "queue.moved": "Die Nachricht wurde in der Warteschlange an Position {position} von {total} verschoben.",
  "queue.attachment": "Anhang",
  "queue.hold.named": "Wartet – {name} arbeitet in {channel}",
  "queue.hold.unnamed": "Wartet – dieser Agent arbeitet in {channel}",
  "queue.hold.providerRestart": "Wartet – {provider} startet neu, sobald die laufenden Aufgaben beendet sind",
  "queue.hold.signIn": "Wartet – {provider} muss angemeldet werden",
  "queue.item.label": "Nachricht {position} in der Warteschlange: {preview}",
  "queue.item.labelEditing": "Nachricht {position} in der Warteschlange, in Bearbeitung: {preview}",
  "queue.item.editing": "In Bearbeitung",
  "queue.item.steerLabel": "Nachricht {position} aus der Warteschlange steuern",
  "queue.item.steerTooltip": "Nachricht steuern",
  "queue.item.steer": "Steuern",
  "queue.item.sendNowLabel": "Agent stoppen und Nachricht {position} aus der Warteschlange jetzt senden",
  "queue.item.sendNowTooltip": "Agent stoppen und diese Nachricht jetzt senden",
  "queue.item.sendNow": "Jetzt senden",
  "queue.item.afterTurn.providerUnsupported": "Steuern nicht möglich: wird nach diesem Durchgang gesendet",
  "queue.item.afterTurn.steerFailed": "Steuern abgelehnt: wird nach diesem Durchgang gesendet",
  "queue.item.afterTurn.routineRun": "Routine läuft: wird danach gesendet",
  "queue.item.afterTurn.agentRequest": "Agentenanfrage läuft: wird danach gesendet",
  "queue.item.steerFallback.providerUnsupported":
    "Dieses Modell kann mitten in einem Durchgang keine Nachricht annehmen, daher wird sie direkt nach dem aktuellen Durchgang gesendet.",
  "queue.item.steerFallback.steerFailed":
    "Der Agent hat die Nachricht mitten im Durchgang nicht angenommen, daher wird sie direkt nach dem aktuellen Durchgang gesendet. Klicke auf Steuern, um es erneut zu versuchen.",
  "queue.item.steerFallback.routineRun": "Gerade läuft eine Routine, daher wird die Nachricht direkt danach gesendet.",
  "queue.item.steerFallback.agentRequest":
    "Gerade läuft eine Anfrage eines anderen Agenten, daher wird die Nachricht direkt danach gesendet.",
  "queue.item.runAsTask": "In neuem Thread ausführen",
  "queue.item.runAsTaskLabel": "Nachricht {position} aus der Warteschlange in einem neuen Thread ausführen",
  "queue.item.deleteLabel": "Nachricht {position} aus der Warteschlange löschen",
  "queue.item.deleteTooltip": "Nachricht löschen",
  "queue.item.editLabel": "Nachricht {position} in der Warteschlange bearbeiten",
  "queue.item.editTooltip": "Nachricht bearbeiten",
  "queue.deleteHeld.title": "Nachricht aus der Warteschlange löschen?",
  "queue.deleteHeld.body": "Ein anderes Gerät bearbeitet diese Nachricht. Der Agent wird sie nicht erhalten.",
  "queue.deleteHeld.keep": "Behalten",
} as const satisfies PartialTranslation<typeof source>;
