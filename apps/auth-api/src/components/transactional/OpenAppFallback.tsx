import { Portal } from "@solidjs/web";
import { type Accessor, createSignal, createUniqueId, onCleanup, Show } from "solid-js";
import { detectDownloadPlatform } from "../../lib/download-platforms";
import { OPENBOT_DOWNLOAD_LINKS } from "../../lib/landing-links";
import { LandingIcon } from "../landing/LandingIcon";
import { Button } from "../ui/button";
import type { OpenAppFallbackText } from "./page-text";

const OPEN_APP_HINT_DELAY_MS = 1200;

export interface OpenAppFallback {
  arm: () => void;
  open: Accessor<boolean>;
  close: () => void;
}

export function createOpenAppFallback(): OpenAppFallback {
  const [open, setOpen] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  const cancel = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    window.removeEventListener("pagehide", cancel);
    document.removeEventListener("visibilitychange", cancelWhenHidden);
  };
  const cancelWhenHidden = () => {
    if (document.visibilityState === "hidden") cancel();
  };
  onCleanup(cancel);

  const arm = () => {
    cancel();
    window.addEventListener("pagehide", cancel);
    document.addEventListener("visibilitychange", cancelWhenHidden);
    timer = setTimeout(() => {
      cancel();
      setOpen(true);
    }, OPEN_APP_HINT_DELAY_MS);
  };

  return { arm, open, close: () => setOpen(false) };
}

export interface OpenAppLinkCopy {
  link: string;
  label: string;
  copied: string;
}

export function OpenAppFallbackDialog(props: {
  fallback: OpenAppFallback;
  text: OpenAppFallbackText;
  copy?: OpenAppLinkCopy | undefined;
}) {
  const titleId = createUniqueId();
  let dialog: HTMLDialogElement | undefined;
  const platform = () => detectDownloadPlatform(globalThis.navigator ?? {}) ?? "macos";

  const openDialog = (element: HTMLDialogElement) => {
    dialog = element;
    element.addEventListener("click", (event) => {
      if (event.target === element) element.close();
    });
    queueMicrotask(() => {
      if (!element.open) element.showModal();
    });
  };

  return (
    <Show when={props.fallback.open()}>
      <Portal>
        <dialog ref={openDialog} class="plugin-dialog" aria-labelledby={titleId} onClose={props.fallback.close}>
          <h2 class="plugin-dialog-title" id={titleId}>
            {props.text.title}
          </h2>
          <p class="plugin-dialog-copy">{props.text.body}</p>
          <div class="plugin-dialog-actions">
            <button class="plugin-dialog-dismiss" type="button" onClick={() => dialog?.close()}>
              {props.text.dismiss}
            </button>
            <Show when={props.copy}>{(copy) => <CopyAppLinkButton copy={copy()} />}</Show>
            <Button
              autofocus={!props.copy}
              href={OPENBOT_DOWNLOAD_LINKS[platform()]}
              variant={props.copy ? "secondary" : "primary"}
              size="sm"
              icon="download"
            >
              {props.text.download[platform()]}
            </Button>
          </div>
        </dialog>
      </Portal>
    </Show>
  );
}

function CopyAppLinkButton(props: { copy: OpenAppLinkCopy }) {
  const [copied, setCopied] = createSignal(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.copy.link);
    } catch {
      return;
    }
    setCopied(true);
  };
  const icon = () => (copied() ? "check" : "copy");
  return (
    <button
      type="button"
      autofocus
      class="landing-button landing-button-primary landing-button-sm"
      onClick={() => void copy()}
    >
      <LandingIcon name={icon()} />
      {copied() ? props.copy.copied : props.copy.label}
    </button>
  );
}
