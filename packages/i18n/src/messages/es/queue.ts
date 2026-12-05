import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/queue";

export const messages = {
  "queue.label": "Cola de mensajes",
  "queue.moved": "Se movió el mensaje en cola a la posición {position} de {total}.",
  "queue.attachment": "Archivo adjunto",
  "queue.hold.named": "En espera: {name} está trabajando en {channel}",
  "queue.hold.unnamed": "En espera: este agente está trabajando en {channel}",
  "queue.hold.providerRestart": "En espera: {provider} se reinicia cuando terminen sus tareas en curso",
  "queue.hold.signIn": "En espera: {provider} necesita iniciar sesión",
  "queue.item.label": "Mensaje en cola {position}: {preview}",
  "queue.item.labelEditing": "Mensaje en cola {position}, en edición: {preview}",
  "queue.item.editing": "En edición",
  "queue.item.steerLabel": "Orientar con el mensaje en cola {position}",
  "queue.item.steerTooltip": "Orientar con el mensaje",
  "queue.item.steer": "Orientar",
  "queue.item.sendNowLabel": "Detener al agente y enviar ahora el mensaje en cola {position}",
  "queue.item.sendNowTooltip": "Detener al agente y enviar este mensaje ahora",
  "queue.item.sendNow": "Enviar ahora",
  "queue.item.afterTurn.providerUnsupported": "No se puede orientar: se envía tras este turno",
  "queue.item.afterTurn.steerFailed": "Orientación rechazada: se envía tras este turno",
  "queue.item.afterTurn.routineRun": "Rutina en curso: se envía después",
  "queue.item.afterTurn.agentRequest": "Solicitud de agente en curso: se envía después",
  "queue.item.steerFallback.providerUnsupported":
    "Este modelo no puede recibir un mensaje a mitad de un turno, así que se envía justo cuando termine el turno actual.",
  "queue.item.steerFallback.steerFailed":
    "El agente no aceptó el mensaje a mitad de su turno, así que se envía justo cuando termine el turno actual. Haz clic en Orientar para intentarlo de nuevo.",
  "queue.item.steerFallback.routineRun":
    "Ahora se está ejecutando una rutina, así que el mensaje se envía justo cuando termine.",
  "queue.item.steerFallback.agentRequest":
    "Ahora se está ejecutando la solicitud de otro agente, así que el mensaje se envía justo cuando termine.",
  "queue.item.runAsTask": "Ejecutar en un hilo nuevo",
  "queue.item.runAsTaskLabel": "Ejecutar el mensaje en cola {position} en un hilo nuevo",
  "queue.item.deleteLabel": "Eliminar mensaje en cola {position}",
  "queue.item.deleteTooltip": "Eliminar mensaje",
  "queue.item.editLabel": "Editar mensaje en cola {position}",
  "queue.item.editTooltip": "Editar mensaje",
  "queue.deleteHeld.title": "¿Eliminar mensaje en cola?",
  "queue.deleteHeld.body": "Otro dispositivo está editando este mensaje. El agente no lo recibirá.",
  "queue.deleteHeld.keep": "Conservar",
} as const satisfies PartialTranslation<typeof source>;
