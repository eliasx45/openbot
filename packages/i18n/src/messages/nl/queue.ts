import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/queue";

export const messages = {
  "queue.label": "Berichtenwachtrij",
  "queue.moved": "Bericht in wachtrij verplaatst naar positie {position} van {total}.",
  "queue.attachment": "Bijlage",
  "queue.hold.named": "Wachten - {name} is bezig in {channel}",
  "queue.hold.unnamed": "Wachten - deze agent is bezig in {channel}",
  "queue.hold.providerRestart": "Wachten - {provider} herstart wanneer de lopende taken klaar zijn",
  "queue.hold.signIn": "Wacht – {provider} moet worden aangemeld",
  "queue.item.label": "Bericht in wachtrij {position}: {preview}",
  "queue.item.labelEditing": "Bericht in wachtrij {position}, wordt bewerkt: {preview}",
  "queue.item.editing": "Bewerken",
  "queue.item.steerLabel": "Bijsturen met bericht in wachtrij {position}",
  "queue.item.steerTooltip": "Bijsturen met bericht",
  "queue.item.steer": "Bijsturen",
  "queue.item.sendNowLabel": "Stop de agent en verzend wachtrijbericht {position} nu",
  "queue.item.sendNowTooltip": "Stop de agent en verzend dit bericht nu",
  "queue.item.sendNow": "Nu verzenden",
  "queue.item.afterTurn.providerUnsupported": "Bijsturen kan niet: wordt na deze beurt verstuurd",
  "queue.item.afterTurn.steerFailed": "Bijsturen geweigerd: wordt na deze beurt verstuurd",
  "queue.item.afterTurn.routineRun": "Routine bezig: wordt daarna verstuurd",
  "queue.item.afterTurn.agentRequest": "Verzoek van agent bezig: wordt daarna verstuurd",
  "queue.item.steerFallback.providerUnsupported":
    "Dit model kan midden in een beurt geen bericht aannemen, dus het wordt direct na de huidige beurt verstuurd.",
  "queue.item.steerFallback.steerFailed":
    "De agent nam het bericht midden in de beurt niet aan, dus het wordt direct na de huidige beurt verstuurd. Klik op Bijsturen om het opnieuw te proberen.",
  "queue.item.steerFallback.routineRun": "Er loopt nu een routine, dus het bericht wordt direct daarna verstuurd.",
  "queue.item.steerFallback.agentRequest":
    "Er loopt nu een verzoek van een andere agent, dus het bericht wordt direct daarna verstuurd.",
  "queue.item.runAsTask": "Uitvoeren in nieuwe thread",
  "queue.item.runAsTaskLabel": "Bericht in wachtrij {position} uitvoeren in een nieuwe thread",
  "queue.item.deleteLabel": "Bericht in wachtrij {position} verwijderen",
  "queue.item.deleteTooltip": "Bericht verwijderen",
  "queue.item.editLabel": "Bericht in wachtrij {position} bewerken",
  "queue.item.editTooltip": "Bericht bewerken",
  "queue.deleteHeld.title": "Bericht in wachtrij verwijderen?",
  "queue.deleteHeld.body": "Een ander apparaat bewerkt dit bericht. De agent ontvangt het niet.",
  "queue.deleteHeld.keep": "Bewaren",
} as const satisfies PartialTranslation<typeof source>;
