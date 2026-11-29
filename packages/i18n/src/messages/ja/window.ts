import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/window";

export const messages = {
  "window.localHostTitle": "OpenBot ローカルホスト",
  "window.localClientTitle": "OpenBot ローカルクライアント",
  "window.computerUsePermissionTitle": "Computer Use をオンにする",
  "window.rendererStoppedTitle": "OpenBot が停止しました",
  "window.rendererStoppedBody":
    "ウィンドウが何度か停止しました。チャットは保存されており、エージェントは動作を続けています。",
  "window.rendererStoppedReload": "再読み込み",
  "window.renderFailedTitle": "このウィンドウが動作しなくなりました",
  "window.renderFailedBody":
    "チャットは保存されており、エージェントは動作を続けています。続けるにはウィンドウを再読み込みしてください。",
} as const satisfies PartialTranslation<typeof source>;
