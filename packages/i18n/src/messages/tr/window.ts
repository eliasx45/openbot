import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/window";

export const messages = {
  "window.localHostTitle": "OpenBot Ana Makinesi (Yerel)",
  "window.localClientTitle": "OpenBot İstemcisi (Yerel)",
  "window.computerUsePermissionTitle": "Bilgisayar Kullanımını aç",
  "window.rendererStoppedTitle": "OpenBot çalışmayı durdurdu",
  "window.rendererStoppedBody":
    "Pencere birkaç kez durdu. Sohbetleriniz kaydedildi ve ajanlarınız çalışmaya devam ediyor.",
  "window.rendererStoppedReload": "Yeniden yükle",
  "window.renderFailedTitle": "Bu pencere çalışmayı durdurdu",
  "window.renderFailedBody":
    "Sohbetleriniz kaydedildi ve ajanlarınız çalışmaya devam ediyor. Devam etmek için pencereyi yeniden yükleyin.",
} as const satisfies PartialTranslation<typeof source>;
