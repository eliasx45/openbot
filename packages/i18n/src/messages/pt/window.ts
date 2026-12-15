import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/window";

export const messages = {
  "window.localHostTitle": "Anfitrião local do OpenBot",
  "window.localClientTitle": "OpenBot · Cliente local",
  "window.computerUsePermissionTitle": "Ativar o Uso do computador",
  "window.rendererStoppedTitle": "O OpenBot parou de funcionar",
  "window.rendererStoppedBody":
    "A janela parou várias vezes. Suas conversas estão salvas e seus agentes continuam trabalhando.",
  "window.rendererStoppedReload": "Recarregar",
  "window.renderFailedTitle": "Esta janela parou de funcionar",
  "window.renderFailedBody":
    "Suas conversas estão salvas e seus agentes continuam trabalhando. Recarregue a janela para continuar.",
} as const satisfies PartialTranslation<typeof source>;
