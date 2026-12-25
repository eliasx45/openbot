import { toast } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { onSettled } from "solid-js";
import { appPort } from "./app-port";

function opensFileWindow(event: MouseEvent): boolean {
  const [target] = event.composedPath();
  return target instanceof HTMLInputElement && target.type === "file" && !target.disabled;
}

export function FileWindowGuard() {
  const { t } = useText();

  onSettled(() => {
    let removed = false;
    const refuseFileWindow = (event: MouseEvent) => {
      if (!opensFileWindow(event)) return;
      event.preventDefault();
      toast.error(t("error.app.fileWindowUnavailable"), { id: "file-window-unavailable" });
    };
    void appPort()
      .fileWindowsWork()
      .then((work) => {
        if (!work && !removed) document.addEventListener("click", refuseFileWindow, true);
      })
      .catch(() => undefined);
    return () => {
      removed = true;
      document.removeEventListener("click", refuseFileWindow, true);
    };
  });

  return null;
}
