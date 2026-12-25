import {
  CHAT_VISUAL_FRAME_SANDBOX,
  CHAT_VISUAL_STATIC_SANDBOX,
  chatVisualAppTheme,
  chatVisualDocument,
  chatVisualFrameUrl,
  chatVisualStaticDocument,
  chatVisualStaticFrameUrl,
} from "@openbot/contracts/chat-visual";
import { type Accessor, createEffect, createMemo, Match, Show, Switch } from "solid-js";
import { useAmbientMotion } from "../../ambient-motion";
import { documentColorScheme } from "../../document-color-scheme";
import { backdropMotionMessage, backdropPageHtml, useBackdropMotion } from "./backdrop-motion";

export { backdropPageHtml } from "./backdrop-motion";

export type CustomBackdropSource =
  | { kind: "image"; url: string }
  | { kind: "video"; url: string }
  | { kind: "page"; src: string }
  | { kind: "page"; html: string };

function BackdropVideo(props: { url: string; motion: Accessor<boolean>; onReady?: (() => void) | undefined }) {
  let video: HTMLVideoElement | undefined;
  const sync = (moving: boolean) => {
    if (!video) return;
    if (!moving) video.pause();
    else void video.play().catch(() => undefined);
  };
  createEffect(props.motion, sync);
  return (
    <video
      ref={(element) => {
        video = element;
      }}
      class="chat-backdrop-media"
      src={props.url}
      muted
      loop
      playsinline
      preload="auto"
      disablepictureinpicture
      disableremoteplayback
      tabindex={-1}
      onLoadedData={() => {
        sync(props.motion());
        props.onReady?.();
      }}
    />
  );
}

function BackdropPage(props: {
  src?: string;
  srcdoc?: string;
  sandbox: string;
  title: string;
  motion: Accessor<boolean>;
  onReady?: (() => void) | undefined;
}) {
  let frame: HTMLIFrameElement | undefined;
  // The page is an opaque sandboxed frame: it rests and keeps to the frame budget through the script
  // `backdropPageHtml` put first in it, which this message drives. A static page (upstream #18012) runs
  // no script, so the message goes nowhere.
  const tell = (moving: boolean) => frame?.contentWindow?.postMessage(backdropMotionMessage(moving), "*");
  createEffect(props.motion, tell);
  return (
    <iframe
      ref={(element) => {
        frame = element;
      }}
      class="chat-backdrop-media"
      title={props.title}
      sandbox={props.sandbox}
      referrerpolicy="no-referrer"
      tabindex={-1}
      src={props.src}
      srcdoc={props.srcdoc}
      onLoad={() => {
        tell(props.motion());
        props.onReady?.();
      }}
    />
  );
}

export function CustomBackdrop(props: {
  source: CustomBackdropSource;
  title: string;
  remoteContent?: boolean | undefined;
  onReady?: (() => void) | undefined;
}) {
  const theme = () => chatVisualAppTheme(documentColorScheme());
  const backdrop = useBackdropMotion();
  const ambient = useAmbientMotion();
  const motion = () => backdrop() && ambient();
  const staticPage = createMemo(() => props.remoteContent !== true);
  const pageUrl = (isStatic: boolean) => {
    if (!("src" in props.source)) return undefined;
    return isStatic
      ? chatVisualStaticFrameUrl(props.source.src, documentColorScheme())
      : chatVisualFrameUrl(props.source.src, theme());
  };
  const pageDocument = (isStatic: boolean) => {
    if (!("html" in props.source)) return undefined;
    return (isStatic ? chatVisualStaticDocument : chatVisualDocument)(
      isStatic ? props.source.html : backdropPageHtml(props.source.html),
      {
        theme: theme(),
        appearance: documentColorScheme(),
      },
    );
  };
  const pageFrame = (isStatic: boolean) => (
    <BackdropPage
      motion={motion}
      onReady={props.onReady}
      title={props.title}
      sandbox={isStatic ? CHAT_VISUAL_STATIC_SANDBOX : CHAT_VISUAL_FRAME_SANDBOX}
      src={pageUrl(isStatic)}
      srcdoc={pageDocument(isStatic)}
    />
  );
  return (
    <div
      class={["chat-backdrop chat-backdrop-custom", { "chat-backdrop-page": props.source.kind === "page" }]}
      aria-hidden="true"
    >
      <Switch>
        <Match when={props.source.kind === "image" ? props.source.url : undefined}>
          {(url) => (
            <img
              class="chat-backdrop-media"
              src={url()}
              alt=""
              draggable={false}
              onLoad={() => props.onReady?.()}
              onError={() => props.onReady?.()}
            />
          )}
        </Match>
        <Match when={props.source.kind === "video" ? props.source.url : undefined}>
          {(url) => <BackdropVideo url={url()} motion={motion} onReady={props.onReady} />}
        </Match>
        <Match when={props.source.kind === "page"}>
          <Show when={staticPage()} fallback={pageFrame(false)}>
            {pageFrame(true)}
          </Show>
        </Match>
      </Switch>
    </div>
  );
}
