import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/queue";

export const messages = {
  "queue.label": "Kolejka wiadomości",
  "queue.moved": "Przeniesiono wiadomość z kolejki na pozycję {position} z {total}.",
  "queue.attachment": "Załącznik",
  "queue.hold.named": "Oczekiwanie – {name} pracuje w kanale {channel}",
  "queue.hold.unnamed": "Oczekiwanie – ten agent pracuje w kanale {channel}",
  "queue.hold.providerRestart": "Oczekiwanie – {provider} uruchomi się ponownie po zakończeniu bieżących zadań",
  "queue.hold.signIn": "Oczekiwanie – {provider} wymaga zalogowania",
  "queue.item.label": "Wiadomość w kolejce {position}: {preview}",
  "queue.item.labelEditing": "Wiadomość w kolejce {position}, edycja: {preview}",
  "queue.item.editing": "Edycja",
  "queue.item.steerLabel": "Pokieruj wiadomością z kolejki {position}",
  "queue.item.steerTooltip": "Pokieruj wiadomością",
  "queue.item.steer": "Pokieruj",
  "queue.item.sendNowLabel": "Zatrzymaj agenta i wyślij teraz wiadomość z kolejki {position}",
  "queue.item.sendNowTooltip": "Zatrzymaj agenta i wyślij tę wiadomość teraz",
  "queue.item.sendNow": "Wyślij teraz",
  "queue.item.afterTurn.providerUnsupported": "Nie można pokierować: wyśle się po tej turze",
  "queue.item.afterTurn.steerFailed": "Kierowanie odrzucone: wyśle się po tej turze",
  "queue.item.afterTurn.routineRun": "Trwa rutyna: wyśle się po niej",
  "queue.item.afterTurn.agentRequest": "Trwa prośba agenta: wyśle się po niej",
  "queue.item.steerFallback.providerUnsupported":
    "Ten model nie przyjmuje wiadomości w trakcie tury, więc wyśle się zaraz po zakończeniu bieżącej tury.",
  "queue.item.steerFallback.steerFailed":
    "Agent nie przyjął wiadomości w trakcie tury, więc wyśle się zaraz po zakończeniu bieżącej tury. Kliknij Pokieruj, aby spróbować ponownie.",
  "queue.item.steerFallback.routineRun": "Trwa teraz rutyna, więc wiadomość wyśle się zaraz po jej zakończeniu.",
  "queue.item.steerFallback.agentRequest":
    "Trwa teraz prośba innego agenta, więc wiadomość wyśle się zaraz po jej zakończeniu.",
  "queue.item.runAsTask": "Uruchom w nowym wątku",
  "queue.item.runAsTaskLabel": "Uruchom wiadomość z kolejki {position} w nowym wątku",
  "queue.item.deleteLabel": "Usuń wiadomość z kolejki {position}",
  "queue.item.deleteTooltip": "Usuń wiadomość",
  "queue.item.editLabel": "Edytuj wiadomość z kolejki {position}",
  "queue.item.editTooltip": "Edytuj wiadomość",
  "queue.deleteHeld.title": "Usunąć wiadomość z kolejki?",
  "queue.deleteHeld.body": "Inne urządzenie edytuje tę wiadomość. Agent jej nie otrzyma.",
  "queue.deleteHeld.keep": "Zachowaj",
} as const satisfies PartialTranslation<typeof source>;
