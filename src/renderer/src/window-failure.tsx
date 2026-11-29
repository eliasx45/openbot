import { DEFAULT_APP_LANGUAGE } from "@openbot/contracts/app-language";
import { localeLoaded, resolveLocale, translateFor } from "@openbot/i18n";
import { Button } from "@openbot/ui";
import { reportRenderFailure } from "@openbot/ui/render-failures";
import type { JSX } from "@solidjs/web";
import { Errored } from "solid-js";

function windowTranslate() {
  const locale = resolveLocale(DEFAULT_APP_LANGUAGE, navigator.language);
  return translateFor(localeLoaded(locale) ? locale : "en");
}

export function WindowBoundary(props: { children: JSX.Element }) {
  return (
    <Errored
      fallback={(error) => {
        reportRenderFailure("window", error());
        const t = windowTranslate();
        return (
          <main class="window-render-failure" role="alert">
            <h1 class="window-render-failure-title">{t("window.renderFailedTitle")}</h1>
            <p class="window-render-failure-body">{t("window.renderFailedBody")}</p>
            <Button type="button" onClick={() => window.location.reload()}>
              {t("window.rendererStoppedReload")}
            </Button>
          </main>
        );
      }}
    >
      {props.children}
    </Errored>
  );
}

export function installWindowFailureReports(): void {
  window.addEventListener("error", (event) => {
    if (event.error instanceof Error) reportRenderFailure("window-error", event.error);
  });
  window.addEventListener("unhandledrejection", (event) => reportRenderFailure("unhandled-rejection", event.reason));
}
