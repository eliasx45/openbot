import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/window";

export const messages = {
  "window.localHostTitle": "OpenBot מארח מקומי",
  "window.localClientTitle": "OpenBot לקוח מקומי",
  "window.computerUsePermissionTitle": "הפעלת שליטה במחשב",
  "window.rendererStoppedTitle": "OpenBot הפסיק לעבוד",
  "window.rendererStoppedBody": "החלון נעצר כמה פעמים. הצ׳אטים שלך שמורים, והסוכנים שלך ממשיכים לעבוד.",
  "window.rendererStoppedReload": "טעינה מחדש",
  "window.renderFailedTitle": "החלון הזה הפסיק לעבוד",
  "window.renderFailedBody": "הצ׳אטים שלך שמורים, והסוכנים שלך ממשיכים לעבוד. טען מחדש את החלון כדי להמשיך.",
} as const satisfies PartialTranslation<typeof source>;
