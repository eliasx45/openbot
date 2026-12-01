import { type ChatBackdropBubbles, chatBackdropBubbles } from "@openbot/contracts/chat-visual";
import { ChatBackdrop } from "@openbot/ui/features/conversation/ChatBackdrop";
import {
  backdropPageHtml,
  CustomBackdrop,
  type CustomBackdropSource,
} from "@openbot/ui/features/conversation/CustomBackdrop";
import {
  type ChatBackdropScene,
  customBackdropId,
  isChatBackdropScene,
} from "@openbot/ui/features/conversation/chat-backdrop";
import { prefersReducedMotion } from "@openbot/ui/utils";
import { createEffect, createSignal, For, onCleanup } from "solid-js";
import { useChatBackdrop } from "../../chat-backdrop-preference";
import { hideChatBackgroundForBackdrop } from "../../chat-background";
import { readCustomBackdrop, type CustomBackdrop as SavedBackdrop, useCustomBackdrops } from "../../custom-backdrops";
import { trackBackdropLayer } from "../../fork-backdrop-brightness";
import { setWindowGlass } from "../../window-glass";
import { conversationPort, releaseFilePreviewPage } from "../conversation/conversation-port";
import { setShownBackdropBubbles } from "./backdrop-bubbles";

/** A new backdrop fades in over the one it replaces (both are opaque, so nothing shows through). */
const BACKDROP_FADE_MS = 400;
/** A backdrop that never reports it loaded fades in after this long anyway. */
const READY_TIMEOUT_MS = 1_500;
const ENTER_EASE = "cubic-bezier(0.23, 1, 0.32, 1)";
const EXIT_EASE = "cubic-bezier(0.55, 0, 1, 0.45)";
const LAYER_STYLE = { position: "fixed", inset: "0", "z-index": "-1", "pointer-events": "none" } as const;

function dataUrl(backdrop: SavedBackdrop): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => (typeof reader.result === "string" ? resolve(reader.result) : reject(reader.error));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(backdrop.blob);
  });
}

type ShownBackdrop = {
  source: CustomBackdropSource;
  name: string;
  bubbles: ChatBackdropBubbles | null;
  /** The preview page and video URL this backdrop holds until its layer is gone. */
  page?: string;
  video?: string;
};

type BackdropLayer = { id: number; scene: ChatBackdropScene | null; custom: ShownBackdrop | null };

function release(shown: ShownBackdrop | null): void {
  if (!shown) return;
  releaseFilePreviewPage(shown.page);
  if (shown.video !== undefined) URL.revokeObjectURL(shown.video);
}

export function WindowBackdrop(props: { pages?: "desktop" | "srcdoc"; remoteContent?: boolean | undefined }) {
  const choice = useChatBackdrop();
  const scene = () => {
    const current = choice();
    return isChatBackdropScene(current) ? current : null;
  };
  const customId = () => {
    const current = choice();
    return current === null ? null : customBackdropId(current);
  };
  const saved = useCustomBackdrops();
  const customVersion = () => {
    const id = customId();
    if (id === null) return null;
    return `${id}\0${saved().find((backdrop) => backdrop.id === id)?.createdAt ?? ""}`;
  };
  const [custom, setCustom] = createSignal<ShownBackdrop | null>(null);
  // The custom backdrop version whose reading ended. While a chosen one is still being read, the
  // backdrop shown now stays until the new one can take over.
  const [settled, setSettled] = createSignal<string | null>(null);
  const loading = () => {
    const version = customVersion();
    return version !== null && settled() !== version;
  };

  // A loaded backdrop that never became a layer (replaced before it showed) is released here; one
  // that did is released when its layer is gone.
  let latest: ShownBackdrop | null = null;
  const layered = new WeakSet<ShownBackdrop>();
  const showCustom = (next: ShownBackdrop | null) => {
    if (latest && latest !== next && !layered.has(latest)) release(latest);
    latest = next;
    setCustom(next);
  };
  let shownVersion: string | null = null;

  createEffect(customVersion, (version) => {
    const id = version === null ? null : customId();
    if (id === null) {
      shownVersion = null;
      setSettled(null);
      showCustom(null);
      return;
    }
    if (version === shownVersion) {
      setSettled(version);
      return;
    }
    let cancelled = false;
    const show = async () => {
      const backdrop = await readCustomBackdrop(id);
      if (cancelled) return;
      if (!backdrop) {
        shownVersion = null;
        showCustom(null);
        return;
      }
      const loaded = `${id}\0${backdrop.createdAt}`;
      if (backdrop.kind === "video") {
        const url = URL.createObjectURL(backdrop.blob);
        shownVersion = loaded;
        showCustom({ source: { kind: "video", url }, name: backdrop.name, bubbles: null, video: url });
        return;
      }
      if (backdrop.kind === "image") {
        const url = await dataUrl(backdrop);
        if (cancelled) return;
        shownVersion = loaded;
        showCustom({ source: { kind: "image", url }, name: backdrop.name, bubbles: null });
        return;
      }
      const html = await backdrop.blob.text();
      if (cancelled) return;
      const bubbles = chatBackdropBubbles(html);
      if (props.pages === "srcdoc") {
        shownVersion = loaded;
        showCustom({ source: { kind: "page", html }, name: backdrop.name, bubbles });
        return;
      }
      const src = await conversationPort().agent.addPreviewPage(backdropPageHtml(html));
      if (cancelled) {
        releaseFilePreviewPage(src ?? undefined);
        return;
      }
      shownVersion = src === null ? null : loaded;
      if (src === null) showCustom(null);
      else showCustom({ source: { kind: "page", src }, name: backdrop.name, bubbles, page: src });
    };
    show()
      .catch(() => {
        if (cancelled) return;
        shownVersion = null;
        showCustom(null);
      })
      .finally(() => {
        if (!cancelled) setSettled(version);
      });
    return () => {
      cancelled = true;
    };
  });

  // ------------------------------------------------------------------------------ layers

  const [layers, setLayers] = createSignal<BackdropLayer[]>([]);
  let current: BackdropLayer[] = [];
  const elements = new Map<number, HTMLDivElement>();
  const revealed = new Set<number>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let nextId = 1;
  let firstLayer = true;

  const commit = (next: BackdropLayer[]) => {
    const gone = current.filter((layer) => !next.includes(layer));
    current = next;
    setLayers(next);
    for (const layer of gone) {
      elements.delete(layer.id);
      revealed.delete(layer.id);
      release(layer.custom);
    }
  };
  const later = (ms: number, run: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);
    timers.add(timer);
  };
  const dropBelow = (id: number) => {
    if (current.some((layer) => layer.id === id)) commit(current.filter((layer) => layer.id >= id));
  };
  const reveal = (id: number) => {
    if (revealed.has(id)) return;
    revealed.add(id);
    const element = elements.get(id);
    if (!element) return;
    element.style.opacity = "";
    if (prefersReducedMotion() || typeof element.animate !== "function") {
      dropBelow(id);
      return;
    }
    const fade = element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: BACKDROP_FADE_MS, easing: ENTER_EASE });
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      dropBelow(id);
    };
    fade.addEventListener("finish", finish);
    fade.addEventListener("cancel", finish);
    later(BACKDROP_FADE_MS + 100, finish);
  };
  const leaveAll = () => {
    const leaving = current;
    if (leaving.length === 0) return;
    if (prefersReducedMotion() || typeof document.body.animate !== "function") {
      commit([]);
      return;
    }
    for (const layer of leaving) {
      elements.get(layer.id)?.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: BACKDROP_FADE_MS,
        easing: EXIT_EASE,
        fill: "forwards",
      });
    }
    later(BACKDROP_FADE_MS, () => commit(current.filter((layer) => !leaving.includes(layer))));
  };

  let lastShown: ChatBackdropScene | ShownBackdrop | null = null;
  createEffect(
    () => scene() ?? custom() ?? (loading() ? lastShown : null),
    (shown) => {
      if (shown === lastShown) return;
      lastShown = shown;
      if (shown === null) {
        leaveAll();
        return;
      }
      const layer: BackdropLayer =
        typeof shown === "string"
          ? { id: nextId++, scene: shown, custom: null }
          : { id: nextId++, scene: null, custom: shown };
      if (layer.custom) layered.add(layer.custom);
      // The first backdrop of a fresh window shows at once, as before. A later one waits under the
      // backdrop it replaces until it has loaded, then fades in over it.
      if (firstLayer) revealed.add(layer.id);
      firstLayer = false;
      commit([...current, layer]);
      later(READY_TIMEOUT_MS, () => reveal(layer.id));
    },
  );

  onCleanup(() => {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    for (const layer of current) release(layer.custom);
    if (latest && !layered.has(latest)) release(latest);
  });

  createEffect(
    () => scene() !== null || custom() !== null,
    (active) => {
      if (!active) return;
      setWindowGlass("backdrop", true);
      hideChatBackgroundForBackdrop(true);
      return () => {
        setWindowGlass("backdrop", false);
        hideChatBackgroundForBackdrop(false);
      };
    },
  );
  createEffect(
    () => (scene() === null ? (custom()?.bubbles ?? null) : null),
    (bubbles) => {
      setShownBackdropBubbles(bubbles);
      return () => setShownBackdropBubbles(null);
    },
  );
  return (
    <For each={layers()}>
      {(layer) => {
        let untrack: (() => void) | undefined;
        onCleanup(() => untrack?.());
        return (
          <div
            ref={(element) => {
              elements.set(layer.id, element);
              untrack = trackBackdropLayer(element);
            }}
            class="window-backdrop-layer"
            style={{ ...LAYER_STYLE, opacity: revealed.has(layer.id) ? undefined : "0" }}
            data-backdrop-layer={layer.id}
          >
            {layer.scene !== null ? (
              <ChatBackdrop scene={layer.scene} onReady={() => reveal(layer.id)} />
            ) : layer.custom !== null ? (
              <CustomBackdrop
                source={layer.custom.source}
                title={layer.custom.name}
                remoteContent={props.remoteContent}
                onReady={() => reveal(layer.id)}
              />
            ) : null}
          </div>
        );
      }}
    </For>
  );
}
