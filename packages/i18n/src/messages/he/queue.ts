import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/queue";

export const messages = {
  "queue.label": "תור הודעות",
  "queue.moved": "הודעה בתור הועברה למקום {position} מתוך {total}.",
  "queue.attachment": "קובץ מצורף",
  "queue.hold.named": "ממתין - {name} עובד ב-{channel}",
  "queue.hold.unnamed": "ממתין - הסוכן הזה עובד ב-{channel}",
  "queue.hold.providerRestart": "ממתין - {provider} יופעל מחדש אחרי שהמשימות שרצות בו יסתיימו",
  "queue.hold.signIn": "ממתין - נדרשת התחברות ל-{provider}",
  "queue.item.label": "הודעה בתור {position}: {preview}",
  "queue.item.labelEditing": "הודעה בתור {position}, בעריכה: {preview}",
  "queue.item.editing": "בעריכה",
  "queue.item.steerLabel": "הכוונת הודעה בתור {position}",
  "queue.item.steerTooltip": "הכוונת ההודעה",
  "queue.item.steer": "הכוונה",
  "queue.item.sendNowLabel": "עצור את הסוכן ושלח עכשיו את ההודעה {position} מהתור",
  "queue.item.sendNowTooltip": "עצור את הסוכן ושלח את ההודעה הזו עכשיו",
  "queue.item.sendNow": "שלח עכשיו",
  "queue.item.afterTurn.providerUnsupported": "אי אפשר להכווין: תישלח אחרי התור הזה",
  "queue.item.afterTurn.steerFailed": "ההכוונה נדחתה: תישלח אחרי התור הזה",
  "queue.item.afterTurn.routineRun": "שגרה פועלת: תישלח אחריה",
  "queue.item.steerFallback.providerUnsupported":
    "המודל הזה לא יכול לקבל הודעה באמצע תור, ולכן היא תישלח מיד כשהתור הנוכחי יסתיים.",
  "queue.item.steerFallback.steerFailed":
    "הסוכן לא קיבל את ההודעה באמצע התור, ולכן היא תישלח מיד כשהתור הנוכחי יסתיים. לחצו על הכוונה כדי לנסות שוב.",
  "queue.item.steerFallback.routineRun": "שגרה פועלת עכשיו, ולכן ההודעה תישלח מיד כשהיא תסתיים.",
  "queue.item.runAsTask": "הרצה בשרשור חדש",
  "queue.item.runAsTaskLabel": "הרצת הודעה בתור {position} בשרשור חדש",
  "queue.item.deleteLabel": "מחיקת הודעה בתור {position}",
  "queue.item.deleteTooltip": "מחיקת ההודעה",
  "queue.item.editLabel": "עריכת הודעה בתור {position}",
  "queue.item.editTooltip": "עריכת ההודעה",
  "queue.deleteHeld.title": "למחוק את ההודעה בתור?",
  "queue.deleteHeld.body": "מכשיר אחר עורך את ההודעה הזו. הסוכן לא יקבל אותה.",
  "queue.deleteHeld.keep": "שמירה",
} as const satisfies PartialTranslation<typeof source>;
