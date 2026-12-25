import {
  CHAT_VISUAL_COLOR_SCHEME,
  CHAT_VISUAL_DATA_TOO_MANY,
  CHAT_VISUAL_DATA_UNAVAILABLE,
  CHAT_VISUAL_FRAME_SANDBOX,
  CHAT_VISUAL_STANDALONE_FRAME,
  CHAT_VISUAL_STATE_UNAVAILABLE,
  CHAT_VISUAL_STATIC_SANDBOX,
  type ChatVisualRect,
  type ChatVisualReplyResult,
  type ChatVisualTheme,
  chatVisualDisplayModeMessage,
  chatVisualDocument,
  chatVisualFrameHeight,
  chatVisualFrameUrl,
  chatVisualReplyMessage,
  chatVisualStateReplyMessage,
  chatVisualStaticDocument,
  chatVisualStaticFrameUrl,
  chatVisualThemeMessage,
  parseChatVisualMessage,
} from "@openbot/contracts/chat-visual";
import {
  createRateLimiter,
  PAGE_DATA_RATES,
  type PageDataOperation,
  type PageStateOperation,
  type PageStateReply,
} from "@openbot/contracts/fork-saved-apps";
import type { AttachmentSummary } from "@openbot/contracts/ipc";
import {
  AppWindow,
  Button,
  buttonVariants,
  Check,
  DropdownMenu,
  Ellipsis,
  LoaderCircle,
  Maximize2,
  PanelRight,
  toast,
  Wallpaper,
} from "@openbot/ui";
import { createPresence } from "@openbot/ui/presence";
import { prefersReducedMotion } from "@openbot/ui/utils";
import { Portal } from "@solidjs/web";
import { createEffect, createMemo, createSignal, onSettled, Show, untrack } from "solid-js";
import { type DocumentColorScheme, documentColorScheme } from "../../document-color-scheme";
import { useText } from "../../text";
import { CloseIcon } from "./ConversationIcons";
import { ImageLightbox, type ImageLightboxOpening } from "./ImageLightbox";
import { ZOOM_IN, ZOOM_OUT, zoomTransform } from "./lightbox-motion";
import { safeBrowserUrl } from "./RichMessageText";
import {
  isQuoteShortcut,
  QuoteSelectionButton,
  type QuoteShortcutModifier,
  releaseSelectionAction,
  type SelectionActionsPosition,
  selectionActionsPosition,
  showSelectionAction,
} from "./SelectionActions";

const THEME_TOKENS: ReadonlyArray<readonly [`--${string}`, string]> = [
  ["--foreground", "--openbot-text-primary"],
  ["--muted-foreground", "--openbot-text-muted"],
  ["--muted", "--openbot-bg-surface"],
  ["--card", "--openbot-bg-surface"],
  ["--card-foreground", "--openbot-text-primary"],
  ["--border", "--openbot-border-strong"],
  ["--accent", "--openbot-accent-text"],
  ["--destructive", "--openbot-danger-text"],
  ["--success", "--openbot-success-text"],
  ["--chart-1", "--openbot-chart-1"],
  ["--chart-2", "--openbot-chart-2"],
  ["--chart-3", "--openbot-chart-3"],
  ["--chart-4", "--openbot-chart-4"],
  ["--chart-5", "--openbot-chart-5"],
  ["--chart-6", "--openbot-chart-6"],
  ["--chart-7", "--openbot-chart-7"],
  ["--chart-8", "--openbot-chart-8"],
  ["--chart-positive", "--openbot-chart-positive"],
  ["--chart-negative", "--openbot-chart-negative"],
  ["--chart-other", "--openbot-chart-other"],
  ["--radius", "--openbot-radius-lg"],
  ["--font-sans", "--openbot-font-sans"],
  ["--font-mono", "--openbot-font-mono"],
];

export function visualTheme(element: Element, scheme: DocumentColorScheme): ChatVisualTheme {
  const style = getComputedStyle(element);
  const theme: ChatVisualTheme = { "--background": "transparent", [CHAT_VISUAL_COLOR_SCHEME]: scheme };
  for (const [name, token] of THEME_TOKENS) {
    const value = style.getPropertyValue(token).trim();
    if (value) theme[name] = value;
  }
  return theme;
}

interface ChatVisualProps {
  src?: string | undefined;
  html?: string | undefined;
  title: string;
  height?: number | undefined;
  failed?: boolean;
  fill?: boolean;
  standalone?: boolean;
  fullscreenRef?: ((enter: () => void) => void) | undefined;
  focusOnLoad?: () => boolean;
  onOpenLink: (url: string) => void;
  onOpenFile?: ((path: string) => void) | undefined;
  onMessage?: ((text: string) => void) | undefined;
  onContext?: ((text: string) => void) | undefined;
  onCopyText?: ((text: string) => Promise<void>) | undefined;
  onUse?: (() => void) | undefined;
  isAppShortcut?: ((event: KeyboardEvent) => boolean) | undefined;
  onQuote?: ((text: string) => void) | undefined;
  onOpenInSidePanel?: (() => void) | undefined;
  onUseAsBackdrop?: (() => void) | undefined;
  quoteShortcut?: QuoteShortcutModifier | undefined;
  macWindowControls?: boolean | undefined;
  remoteContent?: boolean | undefined;
  /** Fork (docs/fork/FEATURES.md #123): openbotPage.state; without it the page hears that saved data is not available. */
  onState?: ((request: PageStateOperation) => Promise<PageStateReply>) | undefined;
  /** Fork (docs/fork/FEATURES.md #123): openbotPage.data; main checks the page declared it. */
  onData?: ((request: PageDataOperation) => Promise<PageStateReply>) | undefined;
  /** Fork (docs/fork/FEATURES.md #123): the "Save as app" button of a chat page. */
  saveAsApp?: SaveAsAppAction | undefined;
}

export interface SaveAsAppAction {
  /** Saves the page and answers the app's id. */
  save: () => Promise<string>;
  open: (appId: string) => void;
  /** The app already saved from this page, if any: the button starts as "Saved · Open". */
  savedAppId?: (() => string | null) | undefined;
}

export function ChatVisual(props: ChatVisualProps) {
  const { t } = useText();
  return (
    <Show
      when={!props.failed && (props.html !== undefined || props.src !== undefined)}
      fallback={
        <div
          class={{ "chat-visual-placeholder": true, "chat-visual-reply": props.fill !== true }}
          style={`height: ${chatVisualFrameHeight(undefined, props.height)}px`}
        >
          <Show when={props.failed}>{t("chat.visual.loadFailed", { title: props.title })}</Show>
        </div>
      }
    >
      <VisualFrame {...props} />
    </Show>
  );
}

function VisualFrame(props: ChatVisualProps) {
  const { t } = useText();
  const [theme, setTheme] = createSignal<ChatVisualTheme>();
  const [reported, setReported] = createSignal<number>();
  const [fullscreen, setFullscreen] = createSignal(false);
  const [image, setImage] = createSignal<ImageLightboxOpening | null>(null);
  const [selection, setSelection] = createSignal<{ text: string; rect: ChatVisualRect } | null>(null);
  const [running, setRunning] = createSignal(false);
  let frame: HTMLIFrameElement | undefined;
  let box: HTMLDivElement | undefined;
  let fullscreenOpener: Element | null = null;
  let surface: HTMLElement | undefined;
  let slot: HTMLDivElement | undefined;

  let zoom: Animation | undefined;
  let expandWanted = false;
  const [expandRequested, setExpandRequested] = createSignal(false);
  const [slotHeight, setSlotHeight] = createSignal<number>();
  const expanded = createPresence(expandRequested);
  // Fork (docs/fork/FEATURES.md #123): openbotPage.data calls of this frame, at most 10 in 10 seconds.
  const dataRate = createRateLimiter(PAGE_DATA_RATES);
  const staticPage = createMemo(() => props.remoteContent !== true && !running());
  const url = () => {
    const current = theme();
    if (!current || props.html !== undefined || props.src === undefined) return undefined;
    if (staticPage()) return chatVisualStaticFrameUrl(props.src, documentColorScheme());
    return props.standalone ? props.src : chatVisualFrameUrl(props.src, current);
  };
  const pageDocument = () => {
    const current = theme();
    if (!current || props.html === undefined) return undefined;
    return staticPage()
      ? chatVisualStaticDocument(props.html, { theme: current })
      : chatVisualDocument(props.html, props.standalone ? { standalone: true } : { theme: current });
  };
  const filled = () => props.fill === true || fullscreen();
  const expandable = () => props.fill !== true || props.fullscreenRef !== undefined;
  const sendTheme = () => {
    if (frame && !props.standalone)
      frame.contentWindow?.postMessage(chatVisualThemeMessage(visualTheme(frame, untrack(documentColorScheme))), "*");
  };
  const pageFrame = (isStatic: boolean) => (
    <iframe
      ref={(element) => (frame = element)}
      class={{ "chat-visual-frame": true, "chat-visual-frame-fill": filled() }}
      name={props.standalone ? CHAT_VISUAL_STANDALONE_FRAME : undefined}
      title={props.title}
      sandbox={isStatic ? CHAT_VISUAL_STATIC_SANDBOX : CHAT_VISUAL_FRAME_SANDBOX}
      referrerpolicy="no-referrer"
      loading={props.fill ? undefined : "lazy"}
      src={url()}
      srcdoc={pageDocument()}
      style={filled() ? undefined : `height: ${chatVisualFrameHeight(reported(), props.height)}px`}
      onLoad={() => {
        if (frame && untrack(theme)) {
          sendTheme();
          if (props.focusOnLoad?.()) frame.focus({ preventScroll: true });
        }
      }}
    />
  );

  const userActed = () => document.activeElement === frame && navigator.userActivation.isActive;
  let popoverShown = false;
  const motionAllowed = () => typeof box?.animate === "function" && !prefersReducedMotion();
  const shownSurface = () =>
    surface ? new DOMRect(surface.offsetLeft, surface.offsetTop, surface.offsetWidth, surface.offsetHeight) : undefined;
  const playZoom = (from: string, to: string, timing: KeyframeAnimationOptions) => {
    zoom?.cancel();
    zoom = from === to ? undefined : box?.animate([{ transform: from }, { transform: to }], timing);
  };
  const zoomNow = () => (box && zoom ? getComputedStyle(box).transform : "none");

  const enterFullscreen = (opener: Element | null = document.activeElement) => {
    if (!expandable() || !box || expandWanted) return;
    expandWanted = true;
    setExpandRequested(true);
    if (popoverShown) {
      if (motionAllowed()) playZoom(zoomNow(), "none", ZOOM_IN);
      frame?.focus({ preventScroll: true });
      return;
    }
    fullscreenOpener = opener;
    const inline = box.getBoundingClientRect();
    setSlotHeight(inline.height);
    box.showPopover();
    popoverShown = true;
    setFullscreen(true);
    frame?.focus({ preventScroll: true });
    const shownRect = shownSurface();
    const from = motionAllowed() && shownRect ? zoomTransform(shownRect, inline) : undefined;
    if (from) playZoom(from, "none", ZOOM_IN);
  };
  const exitFullscreen = () => {
    if (!box || !expandWanted) return;
    expandWanted = false;
    const target = slot?.getBoundingClientRect();
    const shownRect = shownSurface();
    const to = motionAllowed() && target && shownRect ? zoomTransform(shownRect, target) : undefined;
    if (to) playZoom(zoomNow(), to, ZOOM_OUT);
    setExpandRequested(false);
  };
  createEffect(expanded.present, (present) => {
    if (present) return;
    zoom?.cancel();
    zoom = undefined;
    if (popoverShown) box?.hidePopover();
    popoverShown = false;
    setSlotHeight(undefined);
  });
  const onToggle = () => {
    const open = popoverShown;
    setFullscreen(open);
    frame?.contentWindow?.postMessage(chatVisualDisplayModeMessage(open ? "fullscreen" : "inline"), "*");
    if (!open && document.activeElement !== frame && fullscreenOpener instanceof HTMLElement)
      fullscreenOpener.focus({ preventScroll: true });
  };

  let quoted: string | undefined;
  const dismiss = () => {
    const selected = selection();
    if (selected) quoted = selected.text;
    setSelection(null);
  };
  const quote = () => {
    const selected = selection();
    if (!selected || !props.onQuote) return;
    quoted = selected.text;
    setSelection(null);
    props.onQuote(selected.text);
  };

  const onMessage = (event: MessageEvent) => {
    const page = frame?.contentWindow;
    if (!page || event.source !== page) return;
    const message = parseChatVisualMessage(event.data);
    if (!message) return;
    const reply = (result: ChatVisualReplyResult | null) => {
      if ("id" in message) page.postMessage(chatVisualReplyMessage(message.id, result), "*");
    };
    switch (message.type) {
      case "size":
        setReported(message.height);
        return;
      case "focused":
        if (document.activeElement === frame) props.onUse?.();
        return;
      case "open-link": {
        reply({});
        if (!userActed()) return;
        const url = safeBrowserUrl(message.url);
        if (!url) return;
        frame?.blur();
        props.onOpenLink(url);
        return;
      }
      case "open-file":
        if (!props.onOpenFile || !userActed()) return reply(null);
        exitFullscreen();
        frame?.blur();
        props.onOpenFile(message.path);
        return reply({});
      case "display-mode":
        if (message.mode === "inline") exitFullscreen();
        else if (userActed()) enterFullscreen();
        reply({ mode: expandWanted ? "fullscreen" : "inline" });
        return;
      case "message":
        if (!props.onMessage || !userActed()) return reply(null);
        exitFullscreen();
        props.onMessage(message.text);
        return reply({});
      case "refused":
        return reply(null);
      case "state": {
        // Fork (docs/fork/FEATURES.md #123): openbotPage.state, answered by the app's host.
        const answer = (outcome: PageStateReply) => {
          if (frame?.contentWindow === page) page.postMessage(chatVisualStateReplyMessage(message.id, outcome), "*");
        };
        if (!props.onState) return answer({ ok: false, error: CHAT_VISUAL_STATE_UNAVAILABLE });
        props.onState(message.request).then(answer, () => answer({ ok: false, error: CHAT_VISUAL_STATE_UNAVAILABLE }));
        return;
      }
      case "data": {
        // Fork (docs/fork/FEATURES.md #123): openbotPage.data, answered by main for a page that declared it.
        const answer = (outcome: PageStateReply) => {
          if (frame?.contentWindow === page) page.postMessage(chatVisualStateReplyMessage(message.id, outcome), "*");
        };
        if (!props.onData) return answer({ ok: false, error: CHAT_VISUAL_DATA_UNAVAILABLE });
        if (!dataRate.take()) return answer({ ok: false, error: CHAT_VISUAL_DATA_TOO_MANY });
        props.onData(message.request).then(answer, () => answer({ ok: false, error: CHAT_VISUAL_DATA_UNAVAILABLE }));
        return;
      }
      case "context":
        if (!props.onContext || !userActed()) return reply(null);
        props.onContext(message.text);
        return reply({});
      case "copy-text": {
        if (!props.onCopyText || !userActed()) return reply(null);
        props.onCopyText(message.text).then(
          () => {
            toast(t("common.copied"));
            reply({});
          },
          () => {
            toast.error(t("app.clipboard.copyFailed"));
            reply(null);
          },
        );
        return;
      }
      case "open-image":
        if (!userActed()) return;
        exitFullscreen();
        frame?.blur();
        setImage({ images: [pageImage(message.src, message.name)], index: 0 });
        return;
      case "selection":
        if (message.text === quoted) return;
        quoted = undefined;
        if (!props.onQuote || !message.text) return setSelection(null);
        showSelectionAction(dismiss);
        setSelection({ text: message.text, rect: message.rect });
        return;
      case "key": {
        const { key } = message;
        if (key.key === "Escape" && !key.metaKey && !key.ctrlKey) return exitFullscreen();
        if (!frame || !userActed()) return;
        if (selection() && isQuoteShortcut(key, props.quoteShortcut ?? "ctrl")) {
          exitFullscreen();
          frame.blur();
          return quote();
        }
        const event = new KeyboardEvent("keydown", { ...key, bubbles: true, cancelable: true, composed: true });
        if (!props.isAppShortcut?.(event)) return;
        exitFullscreen();
        frame.blur();
        frame.dispatchEvent(event);
        return;
      }
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") dismiss();
    if (event.key === "Escape" && expandWanted && !event.defaultPrevented) {
      event.preventDefault();
      exitFullscreen();
    }
  };
  const onBoxClick = (event: MouseEvent) => {
    if (event.target === box) exitFullscreen();
  };

  let quoteLayer: HTMLDivElement | undefined;
  const onPointerDown = (event: PointerEvent) => {
    if (!(event.target instanceof Node && quoteLayer?.contains(event.target))) dismiss();
  };

  onSettled(() => {
    if (frame) setTheme(visualTheme(frame, untrack(documentColorScheme)));
    props.fullscreenRef?.(enterFullscreen);
    window.addEventListener("message", onMessage);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    box?.addEventListener("toggle", onToggle);
    box?.addEventListener("click", onBoxClick);
    return () => {
      window.removeEventListener("message", onMessage);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
      releaseSelectionAction(dismiss);
      box?.removeEventListener("toggle", onToggle);
      box?.removeEventListener("click", onBoxClick);
    };
  });
  let shownScheme = untrack(documentColorScheme);
  createEffect(documentColorScheme, (scheme) => {
    if (scheme === shownScheme) return;
    shownScheme = scheme;
    if (untrack(theme)) sendTheme();
  });

  return (
    <>
      <div
        ref={(element) => {
          box = element;
          expanded.ref(element);
        }}
        class={{
          "chat-visual-box": true,
          "chat-visual-reply": props.fill !== true,
          "chat-visual-box-fill": props.fill === true,
        }}
        popover={expandable() ? "manual" : undefined}
      >
        <section
          ref={(element) => (surface = element)}
          class="chat-visual-surface"
          aria-label={fullscreen() ? props.title : undefined}
        >
          <Show when={fullscreen()}>
            <header class="message-preview-dialog-header">
              <h2 class="message-preview-dialog-title">{props.title}</h2>
              <Button
                variant="ghost"
                size="icon-sm"
                type="button"
                aria-label={t("chat.visual.exitFullScreen")}
                title={t("chat.visual.exitFullScreen")}
                data-cuelume-tap="close"
                onClick={exitFullscreen}
              >
                <CloseIcon />
              </Button>
            </header>
          </Show>
          <div class="chat-visual-stage" data-fill={filled() ? "" : undefined}>
            <Show when={staticPage()} fallback={pageFrame(false)}>
              {pageFrame(true)}
            </Show>
            <Show when={staticPage()}>
              <div class="chat-visual-static-bar">
                <span>{t("chat.remoteContent.pageStatic")}</span>
                <Button variant="outline" size="sm" type="button" onClick={() => setRunning(true)}>
                  {t("chat.remoteContent.runPage")}
                </Button>
              </div>
            </Show>
          </div>
        </section>
        <Show when={!props.fill}>
          <div class="chat-visual-actions">
            <Show when={props.saveAsApp}>{(action) => <SaveAsAppButton action={action()} />}</Show>
            <Show when={props.onOpenInSidePanel}>
              {(open) => (
                <Button
                  variant="secondary"
                  size="icon-sm"
                  type="button"
                  aria-label={t("chat.visual.openInSidePanel")}
                  title={t("chat.visual.openInSidePanel")}
                  data-cuelume-open=""
                  onClick={() => open()()}
                >
                  <PanelRight aria-hidden="true" />
                </Button>
              )}
            </Show>
            <Show when={props.onUseAsBackdrop}>
              {(setBackdrop) => (
                <DropdownMenu.Root placement="bottom-end" gutter={4} modal={false}>
                  <DropdownMenu.Trigger
                    class={buttonVariants({ variant: "secondary", size: "icon-sm" })}
                    aria-label={t("chat.actions.more")}
                    title={t("chat.actions.more")}
                  >
                    <Ellipsis aria-hidden="true" />
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content aria-label={t("chat.actions.more")}>
                      <DropdownMenu.Item onSelectAfterClose={setBackdrop()}>
                        <Wallpaper aria-hidden="true" />
                        <span>{t("chat.menu.useAsBackdrop")}</span>
                      </DropdownMenu.Item>
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              )}
            </Show>
            <Button
              variant="secondary"
              size="icon-sm"
              type="button"
              aria-label={t("chat.visual.fullScreen")}
              title={t("chat.visual.fullScreen")}
              data-cuelume-open=""
              onClick={(event) => enterFullscreen(event.currentTarget)}
            >
              <Maximize2 aria-hidden="true" />
            </Button>
          </div>
        </Show>
        <Show when={!fullscreen() && selection()}>
          {(selected) => (
            <PageQuoteAction
              frame={() => frame}
              rect={selected().rect}
              quoteShortcut={props.quoteShortcut ?? "ctrl"}
              layerRef={(element) => (quoteLayer = element)}
              onQuote={quote}
            />
          )}
        </Show>
        <Show when={image()}>
          {(opening) => (
            <ImageLightbox
              opening={opening()}
              macWindowControls={props.macWindowControls}
              onClose={() => {
                setImage(null);
                frame?.focus({ preventScroll: true });
              }}
            />
          )}
        </Show>
      </div>
      <Show when={slotHeight() !== undefined}>
        <div
          ref={(element) => (slot = element)}
          class="chat-visual-slot chat-visual-reply"
          style={{ height: `${slotHeight() ?? 0}px` }}
          aria-hidden="true"
        />
      </Show>
    </>
  );
}

type SaveAsAppState =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "saved"; appId: string }
  | { kind: "failed"; error: string };

// Fork (docs/fork/FEATURES.md #123): "Save as app" → spinner → "Saved · Open"; a failure shows a short red line.
function SaveAsAppButton(props: { action: SaveAsAppAction }) {
  const { t, errorMessage } = useText();
  const [state, setState] = createSignal<SaveAsAppState>({ kind: "idle" });
  // Signal writes show at the next flush, so a fast second click reads this instead.
  let latest: SaveAsAppState = { kind: "idle" };
  const show = (next: SaveAsAppState) => {
    latest = next;
    setState(next);
  };
  const known = (): SaveAsAppState | null => {
    const appId = props.action.savedAppId?.();
    return appId ? { kind: "saved", appId } : null;
  };
  const shown = () => {
    const current = state();
    return current.kind === "idle" ? (known() ?? current) : current;
  };
  const click = () => {
    const current = latest.kind === "idle" ? (known() ?? latest) : latest;
    if (current.kind === "busy") return;
    if (current.kind === "saved") return props.action.open(current.appId);
    show({ kind: "busy" });
    props.action.save().then(
      (appId) => show({ kind: "saved", appId }),
      (error: unknown) => show({ kind: "failed", error: errorMessage(error, t("chat.visual.saveAsAppFailed")) }),
    );
  };
  const failure = () => {
    const current = shown();
    return current.kind === "failed" ? current.error : undefined;
  };
  const label = () => {
    const current = shown().kind;
    if (current === "busy") return t("chat.visual.savingAsApp");
    return current === "saved" ? t("chat.visual.savedAsApp") : t("chat.visual.saveAsApp");
  };
  return (
    <div class="chat-visual-save-app" data-state={shown().kind}>
      <Button
        variant="secondary"
        size="sm"
        type="button"
        aria-busy={shown().kind === "busy" ? "true" : undefined}
        title={shown().kind === "saved" ? t("chat.visual.openSavedApp") : label()}
        onClick={click}
      >
        <Show
          when={shown().kind === "busy"}
          fallback={
            <Show when={shown().kind === "saved"} fallback={<AppWindow aria-hidden="true" />}>
              <Check aria-hidden="true" />
            </Show>
          }
        >
          <LoaderCircle class="chat-visual-save-app-spin" aria-hidden="true" />
        </Show>
        <span>{label()}</span>
      </Button>
      <Show when={failure()}>
        {(error) => (
          <p class="chat-visual-save-app-error" role="alert">
            {error()}
          </p>
        )}
      </Show>
    </div>
  );
}

function PageQuoteAction(props: {
  frame: () => HTMLIFrameElement | undefined;
  rect: ChatVisualRect;
  quoteShortcut: QuoteShortcutModifier;
  layerRef: (element: HTMLDivElement) => void;
  onQuote: () => void;
}) {
  const { t } = useText();
  const [position, setPosition] = createSignal<SelectionActionsPosition | null>(null);
  let bar: HTMLDivElement | undefined;

  const place = () => {
    const frame = props.frame();
    if (!bar || !frame) return;
    const box = frame.getBoundingClientRect();
    const style = getComputedStyle(frame);
    const top = box.top + frame.clientTop + Number.parseFloat(style.paddingTop);
    const left = box.left + frame.clientLeft + Number.parseFloat(style.paddingLeft);
    const selected = {
      top: Math.max(box.top, top + props.rect.top),
      left: Math.max(box.left, left + props.rect.left),
      bottom: Math.min(box.bottom, top + props.rect.bottom),
      right: Math.min(box.right, left + props.rect.right),
    };
    if (selected.bottom < selected.top || selected.right < selected.left) {
      setPosition(null);
      return;
    }
    setPosition(
      selectionActionsPosition(
        [{ ...selected, width: selected.right - selected.left, height: selected.bottom - selected.top }],
        bar.getBoundingClientRect(),
        { width: window.innerWidth, height: window.innerHeight },
      ),
    );
  };

  createEffect(
    () => props.rect,
    () => place(),
  );
  onSettled(() => {
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  });

  return (
    <Portal>
      <div
        ref={props.layerRef}
        class="selection-actions-layer"
        data-placement={position()?.placement ?? "bottom"}
        data-ready={position() ? "true" : "false"}
        style={{ top: `${position()?.top ?? 0}px`, left: `${position()?.left ?? 0}px` }}
      >
        <div
          ref={(element) => (bar = element)}
          class="selection-actions-bar"
          role="toolbar"
          aria-label={t("chat.selection.label")}
        >
          <div class="selection-actions-content">
            <QuoteSelectionButton quoteShortcut={props.quoteShortcut} onQuote={props.onQuote} />
          </div>
        </div>
      </div>
    </Portal>
  );
}

function pageImage(src: string, name: string): AttachmentSummary {
  return {
    id: "chat-visual-image",
    name,
    size: 0,
    kind: "image",
    mimeType: "image/*",
    previewKind: "image",
    previewUrl: src,
  };
}
