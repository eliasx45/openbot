import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/queue";

export const messages = {
  "queue.label": "File d’attente des messages",
  "queue.moved": "Message en attente déplacé en position {position} sur {total}.",
  "queue.attachment": "Pièce jointe",
  "queue.hold.named": "En attente – {name} travaille dans {channel}",
  "queue.hold.unnamed": "En attente – cet agent travaille dans {channel}",
  "queue.hold.providerRestart": "En attente – {provider} redémarre à la fin de ses tâches en cours",
  "queue.hold.signIn": "En attente – {provider} doit être connecté",
  "queue.item.label": "Message en attente {position} : {preview}",
  "queue.item.labelEditing": "Message en attente {position}, en cours de modification : {preview}",
  "queue.item.editing": "Modification",
  "queue.item.steerLabel": "Orienter le message en attente {position}",
  "queue.item.steerTooltip": "Orienter le message",
  "queue.item.steer": "Orienter",
  "queue.item.sendNowLabel": "Arrêter l’agent et envoyer maintenant le message en file {position}",
  "queue.item.sendNowTooltip": "Arrêter l’agent et envoyer ce message maintenant",
  "queue.item.sendNow": "Envoyer maintenant",
  "queue.item.afterTurn.providerUnsupported": "Impossible d'orienter : envoyé après ce tour",
  "queue.item.afterTurn.steerFailed": "Orientation refusée : envoyé après ce tour",
  "queue.item.afterTurn.routineRun": "Routine en cours : envoyé après",
  "queue.item.afterTurn.agentRequest": "Demande d'agent en cours : envoyé après",
  "queue.item.steerFallback.providerUnsupported":
    "Ce modèle ne peut pas recevoir de message en plein tour, il est donc envoyé dès la fin du tour en cours.",
  "queue.item.steerFallback.steerFailed":
    "L'agent n'a pas pris le message en plein tour, il est donc envoyé dès la fin du tour en cours. Cliquez sur Orienter pour réessayer.",
  "queue.item.steerFallback.routineRun": "Une routine est en cours, le message est donc envoyé dès qu'elle se termine.",
  "queue.item.steerFallback.agentRequest":
    "La demande d'un autre agent est en cours, le message est donc envoyé dès qu'elle se termine.",
  "queue.item.runAsTask": "Exécuter dans un nouveau fil",
  "queue.item.runAsTaskLabel": "Exécuter le message en attente {position} dans un nouveau fil",
  "queue.item.deleteLabel": "Supprimer le message en attente {position}",
  "queue.item.deleteTooltip": "Supprimer le message",
  "queue.item.editLabel": "Modifier le message en attente {position}",
  "queue.item.editTooltip": "Modifier le message",
  "queue.deleteHeld.title": "Supprimer le message en attente ?",
  "queue.deleteHeld.body": "Un autre appareil modifie ce message. L’agent ne le recevra pas.",
  "queue.deleteHeld.keep": "Conserver",
} as const satisfies PartialTranslation<typeof source>;
