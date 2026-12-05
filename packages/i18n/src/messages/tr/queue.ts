import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/queue";

export const messages = {
  "queue.label": "Mesaj kuyruğu",
  "queue.moved": "Kuyruktaki mesaj {total} içinden {position}. konuma taşındı.",
  "queue.attachment": "Ek",
  "queue.hold.named": "Bekliyor - {name} {channel} kanalında çalışıyor",
  "queue.hold.unnamed": "Bekliyor - bu ajan {channel} kanalında çalışıyor",
  "queue.hold.providerRestart": "Bekliyor - {provider}, çalışan görevler bitince yeniden başlatılır",
  "queue.hold.signIn": "Bekliyor - {provider} için oturum açılması gerekiyor",
  "queue.item.label": "Kuyruktaki mesaj {position}: {preview}",
  "queue.item.labelEditing": "Kuyruktaki mesaj {position}, düzenleniyor: {preview}",
  "queue.item.editing": "Düzenleniyor",
  "queue.item.steerLabel": "Kuyruktaki mesajı yönlendir {position}",
  "queue.item.steerTooltip": "Mesajı yönlendir",
  "queue.item.steer": "Yönlendir",
  "queue.item.sendNowLabel": "Ajanı durdur ve sıradaki {position}. mesajı şimdi gönder",
  "queue.item.sendNowTooltip": "Ajanı durdur ve bu mesajı şimdi gönder",
  "queue.item.sendNow": "Şimdi gönder",
  "queue.item.afterTurn.providerUnsupported": "Yönlendirilemiyor: bu turdan sonra gönderilir",
  "queue.item.afterTurn.steerFailed": "Yönlendirme reddedildi: bu turdan sonra gönderilir",
  "queue.item.afterTurn.routineRun": "Rutin çalışıyor: ardından gönderilir",
  "queue.item.afterTurn.agentRequest": "Ajan isteği çalışıyor: ardından gönderilir",
  "queue.item.steerFallback.providerUnsupported":
    "Bu model tur ortasında mesaj alamaz, bu yüzden mesaj mevcut tur biter bitmez gönderilir.",
  "queue.item.steerFallback.steerFailed":
    "Ajan mesajı tur ortasında almadı, bu yüzden mesaj mevcut tur biter bitmez gönderilir. Yeniden denemek için Yönlendir'e tıklayın.",
  "queue.item.steerFallback.routineRun": "Şu anda bir rutin çalışıyor, bu yüzden mesaj o biter bitmez gönderilir.",
  "queue.item.steerFallback.agentRequest":
    "Şu anda başka bir ajanın isteği çalışıyor, bu yüzden mesaj o biter bitmez gönderilir.",
  "queue.item.runAsTask": "Yeni mesaj dizisinde çalıştır",
  "queue.item.runAsTaskLabel": "Kuyruktaki {position} numaralı mesajı yeni bir mesaj dizisinde çalıştır",
  "queue.item.deleteLabel": "Kuyruktaki mesajı sil {position}",
  "queue.item.deleteTooltip": "Mesajı sil",
  "queue.item.editLabel": "Kuyruktaki mesajı düzenle {position}",
  "queue.item.editTooltip": "Mesajı düzenle",
  "queue.deleteHeld.title": "Kuyruktaki mesaj silinsin mi?",
  "queue.deleteHeld.body": "Başka bir cihaz bu mesajı düzenliyor. Ajan bu mesajı almayacak.",
  "queue.deleteHeld.keep": "Koru",
} as const satisfies PartialTranslation<typeof source>;
