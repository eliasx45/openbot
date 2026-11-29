import {
  CHAT_VISUAL_FRAME_SANDBOX,
  chatVisualAppTheme,
  chatVisualDocument,
  chatVisualFrameUrl,
} from "@openbot/contracts/chat-visual";
import { type Accessor, createEffect, Match, Switch } from "solid-js";
import { documentColorScheme } from "../../document-color-scheme";
import { backdropMotionMessage, backdropPageHtml, useBackdropMotion } from "./backdrop-motion";

export { backdropPageHtml } from "./backdrop-motion";

export type CustomBackdropSource =
  | { kind: "image"; url: string }
  | { kind: "video"; url: string }
  | { kind: "page"; src: string }
  | { kind: "page"; html: string };

function BackdropVideo(props: { url: string; motion: Accessor<boolean>; onReady?: () => void }) {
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
  title: string;
  motion: Accessor<boolean>;
  onReady?: () => void;
}) {
  let frame: HTMLIFrameElement | undefined;
  // The page is an opaque sandboxed frame: it rests and keeps to the frame budget through the script
  // `backdropPageHtml` put first in it, which this message drives.
  const tell = (moving: boolean) => frame?.contentWindow?.postMessage(backdropMotionMessage(moving), "*");
  createEffect(props.motion, tell);
  return (
    <iframe
      ref={(element) => {
        frame = element;
      }}
      class="chat-backdrop-media"
      title={props.title}
      sandbox={CHAT_VISUAL_FRAME_SANDBOX}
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

export function CustomBackdrop(props: { source: CustomBackdropSource; title: string; onReady?: () => void }) {
  const theme = () => chatVisualAppTheme(documentColorScheme());
  const motion = useBackdropMotion();
  return (
    <div class="chat-backdrop chat-backdrop-custom" aria-hidden="true">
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
        <Match when={"src" in props.source ? props.source.src : undefined}>
          {(src) => (
            <BackdropPage
              title={props.title}
              src={chatVisualFrameUrl(src(), theme())}
              motion={motion}
              onReady={props.onReady}
            />
          )}
        </Match>
        <Match when={"html" in props.source ? props.source.html : undefined}>
          {(html) => (
            <BackdropPage
              title={props.title}
              srcdoc={chatVisualDocument(backdropPageHtml(html()), {
                theme: theme(),
                appearance: documentColorScheme(),
              })}
              motion={motion}
              onReady={props.onReady}
            />
          )}
        </Match>
      </Switch>
    </div>
  );
}
