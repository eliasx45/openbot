import { chatChartFenceType, chatChartHeading, parseChatChart } from "@openbot/contracts/chat-chart";
import {
  CHAT_HTML_PREVIEW_TEXT_PROPERTIES,
  chatHtmlPreviewDocument,
  mermaidMayLoadRemoteContent,
} from "@openbot/contracts/chat-preview";
import { CHAT_VISUAL_MAX_HEIGHT } from "@openbot/contracts/chat-visual";
import { Button, Dialog, Maximize2, SlidingTabs } from "@openbot/ui";
import { prefersReducedMotion } from "@openbot/ui/utils";
import { Dynamic, type JSX } from "@solidjs/web";
import { createMemo, createSignal, Errored, Match, onSettled, Show, Switch, untrack } from "solid-js";
import { ScrollEdges } from "../../components/ScrollEdges";
import { documentColorScheme } from "../../document-color-scheme";
import { useText } from "../../text";
import { CodeBlock, type MessageCodeBlock } from "./CodeBlock";
import { CloseIcon } from "./ConversationIcons";
import { type CodePreviewKind, useChatChartView } from "./chat-chart-view";
import { noteChatRowContent } from "./chat-row-content";
import { createMermaidPreview, type MermaidPreview } from "./createMermaidPreview";
import { createSmoothHeightResize } from "./createSmoothHeightResize";
import { DiagramCanvas } from "./DiagramCanvas";
import { BACKDROP_IN, BACKDROP_OUT, IMAGE_FADE_IN, ZOOM_IN, ZOOM_OUT, ZOOM_OUT_DURATION } from "./lightbox-motion";
import { backgroundBehind, mermaidClipboardHtml, selfContainedSvg } from "./mermaid-clipboard";
import { mermaidDiagram } from "./mermaid-diagram";
import { safeBrowserUrl } from "./RichMessageText";
import { blockSizeKey, rememberedHeight, rememberHeight } from "./remembered-sizes";

type PreviewView = "preview" | "code";

const SWITCH_SETTLE_MS = 400;
const SWITCH_SNAP_PX = 400;

export function CodePreview(props: {
  block: MessageCodeBlock;
  document?: boolean | undefined;
  kind: CodePreviewKind;
  streaming?: boolean;
  takeArrival?: (() => boolean) | undefined;
  onOpenLink: (url: string) => void;
  remoteContent?: boolean | undefined;
}) {
  const { t } = useText();
  const chartView = useChatChartView();
  const chart = createMemo(() =>
    props.kind === "chart" && !props.streaming ? parseChatChart(props.block.code, props.block.language) : null,
  );
  const chartUndrawn = () => props.kind === "chart" && !props.streaming && chart() === null;
  const chartFailed = () => chartUndrawn() && chatChartFenceType(props.block.language) === undefined;
  const [remoteAllowed, setRemoteAllowed] = createSignal(false);
  const remoteBlocked = () =>
    props.kind === "mermaid" &&
    props.remoteContent !== true &&
    !remoteAllowed() &&
    mermaidMayLoadRemoteContent(props.block.code);
  const [view, setView] = createSignal<PreviewView>("preview");
  const [expanded, setExpanded] = createSignal(false);
  let card: HTMLElement | undefined;
  let expandButton: HTMLButtonElement | undefined;
  let resize: HTMLDivElement | undefined;
  let views: HTMLDivElement | undefined;
  let switchedFrom: number | undefined;
  let switchTimer: ReturnType<typeof setTimeout> | undefined;

  const mermaid = createMermaidPreview({
    source: () => props.block.code,
    enabled: () => props.kind === "mermaid" && !props.streaming && !remoteBlocked(),
    watched: () => props.kind === "mermaid",
    element: () => card,
  });
  createSmoothHeightResize({
    container: () => resize,
    content: () => views,
    skip: () =>
      switchedFrom === undefined ||
      Math.abs((views?.getBoundingClientRect().height ?? switchedFrom) - switchedFrom) > SWITCH_SNAP_PX,
  });
  onSettled(() => () => {
    if (switchTimer) clearTimeout(switchTimer);
  });

  const changeView = (value: string) => {
    switchedFrom = views?.getBoundingClientRect().height;
    if (switchTimer) clearTimeout(switchTimer);
    switchTimer = setTimeout(() => {
      switchedFrom = undefined;
    }, SWITCH_SETTLE_MS);
    setView(value === "code" ? "code" : "preview");
  };

  const diagramFailure = () => (props.kind === "mermaid" && !props.streaming ? mermaid.failure() : undefined);
  const invalidDiagramMessage = () => {
    const failure = diagramFailure();
    return failure?.status === "invalid" ? failure.message : "";
  };
  // Fork #174: a diagram that timed out or found no drawing window keeps Preview, Code and Expand; its preview
  // says why with Retry. Only a diagram that can't draw at all (invalid, too large) falls back to its code.
  const retryableFailure = () => {
    const failure = diagramFailure();
    return failure?.status === "timeout" || failure?.status === "unavailable" ? failure : undefined;
  };
  const retryableFailureLabel = () => {
    const failure = retryableFailure();
    if (!failure) return undefined;
    return failure.status === "timeout" ? t("chat.preview.diagramTooSlow") : t("chat.preview.diagramUnavailable");
  };
  const previewable = () =>
    !props.streaming && (!diagramFailure() || retryableFailure() !== undefined) && !chartUndrawn();
  // Fork #145: Copy on a drawn diagram also carries the drawing, as the chat shows it (see
  // mermaid-clipboard.ts); a diagram that doesn't draw copies its source only.
  const copyDiagramHtml = async (): Promise<string | undefined> => {
    // A diagram the chat doesn't draw (remote content off) isn't drawn for the clipboard either.
    if (props.kind !== "mermaid" || props.streaming || remoteBlocked()) return undefined;
    const scheme = documentColorScheme();
    const drawn = await mermaidDiagram(props.block.code, scheme);
    if (drawn.status !== "ready") return undefined;
    const body = card?.querySelector(".message-preview-body") ?? undefined;
    const background = backgroundBehind(body, scheme === "light" ? "rgb(255, 255, 255)" : "rgb(31, 31, 31)");
    return mermaidClipboardHtml(props.block.code, selfContainedSvg(drawn.svg, background));
  };
  const chartHeading = createMemo(() => {
    const spec = chart();
    return spec ? chatChartHeading(spec, t("chat.preview.chartTitle")) : "";
  });
  const title = () => {
    if (props.kind === "html") return t("chat.preview.htmlTitle");
    if (props.kind === "chart") return chartHeading() || t("chat.preview.chartTitle");
    return t("chat.preview.mermaidTitle");
  };
  const content = (fill: boolean) => (
    <Switch>
      <Match when={props.kind === "chart" && chartView}>
        {(view) => (
          <Show when={chart()}>
            {(spec) => (
              <Errored
                fallback={
                  <p class="message-preview-status" role="status">
                    {t("chat.preview.chartInvalid")}
                  </p>
                }
              >
                <Dynamic
                  component={view()}
                  spec={spec()}
                  title={title()}
                  takeArrival={fill ? undefined : props.takeArrival}
                />
              </Errored>
            )}
          </Show>
        )}
      </Match>
      <Match when={props.kind === "html"}>
        <HtmlPreviewFrame html={props.block.code} title={title()} fill={fill} onOpenLink={props.onOpenLink} />
      </Match>
      <Match when={remoteBlocked()}>
        <div class="message-preview-remote">
          <p class="message-preview-status">{t("chat.remoteContent.diagramNotDrawn")}</p>
          <Button variant="outline" size="sm" type="button" onClick={() => setRemoteAllowed(true)}>
            {t("chat.remoteContent.loadDiagram")}
          </Button>
        </div>
      </Match>
      <Match when={fill && mermaid.shown()}>
        {(diagram) => (
          <DiagramCanvas url={diagram().url} width={diagram().width} height={diagram().height} title={title()} />
        )}
      </Match>
      <Match when={props.kind === "mermaid"}>
        <MermaidImage
          preview={mermaid}
          title={title()}
          drawingLabel={t("chat.preview.drawing")}
          failureLabel={retryableFailureLabel()}
          retryLabel={t("common.retry")}
        />
      </Match>
    </Switch>
  );
  const previewViews = (code: JSX.Element) => (
    <div class="message-preview-resize" ref={(element) => (resize = element)}>
      <SlidingTabs.ContentSlot class="message-preview-views" ref={(element) => (views = element)}>
        <SlidingTabs.Panel value="preview" class="message-preview-view">
          <Switch
            fallback={
              <div class="message-preview-body" data-preview-kind={props.kind}>
                {content(false)}
              </div>
            }
          >
            <Match when={props.kind === "mermaid"}>
              <ScrollEdges
                axis="y"
                label={title()}
                class="message-preview-scroll"
                viewClass="message-preview-body message-preview-diagram-view"
              >
                {content(false)}
              </ScrollEdges>
            </Match>
            <Match when={props.kind === "html"}>
              <ScrollEdges axis="y" label={title()} class="message-preview-scroll" viewClass="message-preview-body">
                {content(false)}
              </ScrollEdges>
            </Match>
          </Switch>
        </SlidingTabs.Panel>
        <SlidingTabs.Panel value="code" class="message-preview-view">
          {code}
        </SlidingTabs.Panel>
      </SlidingTabs.ContentSlot>
    </div>
  );

  const failedDiagram = (code: JSX.Element) => (
    <>
      <div class="message-preview-failure" role="status">
        <Switch
          fallback={
            <>
              <span>{props.kind === "chart" ? t("chat.preview.chartInvalid") : t("chat.preview.diagramInvalid")}</span>
              <Show when={invalidDiagramMessage()}>
                {(message) => (
                  <pre class="message-preview-failure-detail" dir="ltr">
                    {message()}
                  </pre>
                )}
              </Show>
            </>
          }
        >
          <Match when={diagramFailure()?.status === "too-large"}>
            <span>{t("chat.preview.diagramTooLarge")}</span>
          </Match>
          <Match when={diagramFailure()?.status === "unavailable" || diagramFailure()?.status === "timeout"}>
            <span>
              {diagramFailure()?.status === "timeout"
                ? t("chat.preview.diagramTooSlow")
                : t("chat.preview.diagramUnavailable")}
            </span>
            <Button type="button" variant="ghost" size="xs" onClick={mermaid.retry}>
              {t("common.retry")}
            </Button>
          </Match>
        </Switch>
      </div>
      {code}
    </>
  );

  return (
    <SlidingTabs.Root
      ref={card}
      class="message-preview"
      data-preview-kind={props.kind}
      value={view()}
      onChange={changeView}
    >
      <CodeBlock
        block={props.block}
        document={props.document}
        streaming={props.streaming}
        canWrap={!previewable() || view() === "code"}
        previewTitle={view() === "preview" ? chartHeading() : undefined}
        actions={
          <Show when={previewable()}>
            <SlidingTabs.List class="message-preview-switch" aria-label={t("chat.preview.switchLabel")}>
              <SlidingTabs.Trigger value="preview">{t("chat.preview.preview")}</SlidingTabs.Trigger>
              <SlidingTabs.Trigger value="code">{t("chat.preview.code")}</SlidingTabs.Trigger>
            </SlidingTabs.List>
          </Show>
        }
        trailingActions={
          <Show when={previewable()}>
            <Button
              ref={expandButton}
              type="button"
              variant="ghost"
              size="xs"
              class="message-code-copy message-preview-expand"
              data-cuelume-open=""
              onClick={() => setExpanded(true)}
            >
              <Maximize2 aria-hidden="true" />
              <span>{t("chat.preview.expandLabel")}</span>
            </Button>
          </Show>
        }
        body={previewable() ? previewViews : diagramFailure() || chartFailed() ? failedDiagram : undefined}
        copyHtml={props.kind === "mermaid" ? copyDiagramHtml : undefined}
      />
      <Show when={expanded() && previewable()}>
        <PreviewDialog
          title={title()}
          kind={props.kind}
          origin={() => card}
          onClosed={() => {
            setExpanded(false);
            if (expandButton?.isConnected) expandButton.focus({ preventScroll: true });
          }}
        >
          {content(true)}
        </PreviewDialog>
      </Show>
    </SlidingTabs.Root>
  );
}

function MermaidImage(props: {
  preview: MermaidPreview;
  title: string;
  drawingLabel: string;
  failureLabel?: string | undefined;
  retryLabel: string;
}) {
  const placeholderStyle = (): JSX.CSSProperties => {
    const size = props.preview.reservedSize();
    return size
      ? { width: `min(100%, ${size.width}px)`, "aspect-ratio": `${size.width} / ${size.height}` }
      : { height: `${props.preview.estimatedHeight()}px` };
  };
  return (
    <Show
      when={props.preview.shown()}
      fallback={
        <div
          class="message-preview-placeholder"
          style={placeholderStyle()}
          data-reserved-size={props.preview.reservedSize() ? "" : undefined}
        >
          <Show
            when={props.failureLabel}
            fallback={
              <p class="message-preview-status" role="status">
                {props.drawingLabel}
              </p>
            }
          >
            {(label) => (
              <div class="message-preview-status message-preview-diagram-failure" role="status">
                <span>{label()}</span>
                <Button type="button" variant="ghost" size="xs" onClick={props.preview.retry}>
                  {props.retryLabel}
                </Button>
              </div>
            )}
          </Show>
        </div>
      }
    >
      {(diagram) => (
        <div
          class="message-preview-diagram-stack"
          style={{ width: `min(100%, ${diagram().width}px)` }}
          ref={noteChatRowContent}
        >
          <Show when={props.preview.leaving()}>
            {(old) => (
              <img
                class="message-preview-diagram"
                src={old().url}
                width={old().width}
                height={old().height}
                alt=""
                aria-hidden="true"
                decoding="async"
                draggable={false}
              />
            )}
          </Show>
          <img
            class="message-preview-diagram"
            src={diagram().url}
            width={diagram().width}
            height={diagram().height}
            alt={props.title}
            decoding="async"
            data-entering={props.preview.entering() ? "" : undefined}
            onLoad={() => props.preview.loaded(diagram())}
            onError={() => props.preview.loaded(diagram())}
            onTransitionEnd={props.preview.entered}
          />
        </div>
      )}
    </Show>
  );
}

const CONTENT_FADE_IN: KeyframeAnimationOptions = { ...IMAGE_FADE_IN, delay: 90, fill: "backwards" };
const CONTENT_FADE_OUT: KeyframeAnimationOptions = { duration: 120, easing: "linear", fill: "forwards" };

function PreviewDialog(props: {
  title: string;
  kind: CodePreviewKind;
  origin: () => HTMLElement | undefined;
  onClosed: () => void;
  children: JSX.Element;
}) {
  const { t } = useText();
  let backdrop: HTMLElement | undefined;
  let surface: HTMLElement | undefined;
  let body: HTMLDivElement | undefined;
  let frame: number | undefined;
  let closing = false;
  const animations: Animation[] = [];

  const cancelAnimations = () => {
    for (const animation of animations) animation.cancel();
    animations.length = 0;
  };

  const originTransform = (): string | undefined => {
    const origin = props.origin();
    if (!surface || !origin?.isConnected || prefersReducedMotion()) return undefined;
    const from = origin.getBoundingClientRect();
    const to = surface.getBoundingClientRect();
    if (!from.width || !from.height || !to.width || !to.height) return undefined;
    const x = from.left - to.left;
    const y = from.top - to.top;
    return `translate(${x}px, ${y}px) scale(${from.width / to.width}, ${from.height / to.height})`;
  };

  const open = () => {
    frame = undefined;
    if (closing) return;
    if (!surface?.isConnected || !backdrop) {
      frame = requestAnimationFrame(open);
      return;
    }
    const from = originTransform();
    surface.dataset.shown = "";
    animations.push(backdrop.animate([{ opacity: 0 }, { opacity: 1 }], BACKDROP_IN));
    if (from) {
      animations.push(surface.animate([{ transform: from }, { transform: "none" }], ZOOM_IN));
      if (body) animations.push(body.animate([{ opacity: 0 }, { opacity: 1 }], CONTENT_FADE_IN));
    } else {
      animations.push(surface.animate([{ opacity: 0 }, { opacity: 1 }], IMAGE_FADE_IN));
    }
  };

  const close = () => {
    if (closing) return;
    closing = true;
    if (!surface?.isConnected || !backdrop || animations.length === 0) {
      props.onClosed();
      return;
    }
    const { transform, opacity } = getComputedStyle(surface);
    const backdropOpacity = getComputedStyle(backdrop).opacity;
    const bodyOpacity = body && getComputedStyle(body).opacity;
    cancelAnimations();
    const to = originTransform();
    animations.push(backdrop.animate([{ opacity: backdropOpacity }, { opacity: 0 }], BACKDROP_OUT));
    if (to) {
      animations.push(
        surface.animate([{ transform }, { transform: to }], ZOOM_OUT),
        surface.animate([{ opacity }, { opacity, offset: 0.6 }, { opacity: 0 }], {
          duration: ZOOM_OUT_DURATION,
          fill: "forwards",
        }),
      );
    } else {
      animations.push(
        surface.animate(
          [
            { transform, opacity },
            { transform, opacity: 0 },
          ],
          CONTENT_FADE_OUT,
        ),
      );
    }
    if (body && bodyOpacity)
      animations.push(body.animate([{ opacity: bodyOpacity }, { opacity: 0 }], CONTENT_FADE_OUT));
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (surface?.isConnected) props.onClosed();
    });
  };

  onSettled(() => {
    open();
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      cancelAnimations();
    };
  });

  return (
    <Dialog.Root open onOpenChange={(isOpen) => !isOpen && close()}>
      <Dialog.Portal>
        <Dialog.Overlay ref={backdrop} class="message-preview-backdrop">
          <Dialog.Content ref={surface} class="message-preview-dialog" as="section">
            <header class="message-preview-dialog-header">
              <Dialog.Title class="message-preview-dialog-title">{props.title}</Dialog.Title>
              <Button
                variant="ghost"
                size="icon-sm"
                type="button"
                aria-label={t("common.close")}
                title={t("common.close")}
                data-cuelume-tap="close"
                onClick={close}
              >
                <CloseIcon />
              </Button>
            </header>
            <div ref={(element) => (body = element)} class="message-preview-dialog-body" data-preview-kind={props.kind}>
              {props.children}
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function HtmlPreviewFrame(props: { html: string; title: string; fill: boolean; onOpenLink: (url: string) => void }) {
  // Fork (docs/fork/FEATURES.md #144): the page takes the height it had the last time, before it loads.
  const sizeKey = () => blockSizeKey("html", props.html);
  const [height, setHeight] = createSignal<number | undefined>(untrack(() => rememberedHeight(sizeKey())));
  const [viewportSized, setViewportSized] = createSignal(false);
  let frame: HTMLIFrameElement | undefined;
  let pageBeforeFrameGrew: number | undefined;
  let observedPage: HTMLElement | undefined;
  let resize: ResizeObserver | undefined;
  const measure = () => {
    const root = frame?.contentDocument?.documentElement;
    const view = frame?.contentWindow;
    if (!root || !view) return;
    const scrollbar = Math.max(0, view.innerHeight - root.clientHeight);
    const page = root.getBoundingClientRect().height;
    if (pageBeforeFrameGrew !== undefined && page > pageBeforeFrameGrew + 0.5) setViewportSized(true);
    const next = Math.min(Math.ceil(page + scrollbar), CHAT_VISUAL_MAX_HEIGHT);
    const current = height();
    pageBeforeFrameGrew = next > (current ?? view.innerHeight) ? page : undefined;
    if (current !== undefined && next < current && current - next <= 1) return;
    rememberHeight(sizeKey(), next);
    setHeight(next);
  };
  const applyChatText = () => {
    const root = frame?.contentDocument?.documentElement;
    if (!frame || !root) return;
    const text = getComputedStyle(frame);
    const lineHeight = Number.parseFloat(text.lineHeight) / Number.parseFloat(text.fontSize);
    root.style.setProperty(CHAT_HTML_PREVIEW_TEXT_PROPERTIES.fontFamily, text.fontFamily);
    root.style.setProperty(CHAT_HTML_PREVIEW_TEXT_PROPERTIES.fontSize, text.fontSize);
    root.style.setProperty(
      CHAT_HTML_PREVIEW_TEXT_PROPERTIES.lineHeight,
      Number.isFinite(lineHeight) ? String(lineHeight) : "normal",
    );
    measure();
  };
  const openLink = (event: MouseEvent) => {
    const page = frame?.contentDocument;
    if (!page) return;
    const path = event.composedPath();
    const link = [...page.querySelectorAll("a, area")].find((anchor) => path.includes(anchor));
    if (!link) return;
    event.preventDefault();
    const href = link.getAttribute("href") ?? "";
    if (href.startsWith("#")) {
      const target = page.getElementById(fragmentId(href.slice(1)));
      if (target) page.defaultView?.scrollBy(0, target.getBoundingClientRect().top);
      return;
    }
    const url = safeBrowserUrl(href);
    if (url) props.onOpenLink(url);
  };
  const observePage = () => {
    const root = frame?.contentDocument?.documentElement;
    if (!resize || !root || root === observedPage) return;
    if (observedPage) resize.unobserve(observedPage);
    observedPage = root;
    resize.observe(root);
  };
  onSettled(() => {
    const pageResize = new ResizeObserver(measure);
    const textStyle = new MutationObserver(applyChatText);
    resize = pageResize;
    if (frame) {
      pageResize.observe(frame);
      textStyle.observe(frame.ownerDocument.documentElement, { attributes: true });
    }
    observePage();
    return () => {
      resize = undefined;
      observedPage = undefined;
      pageResize.disconnect();
      textStyle.disconnect();
    };
  });
  return (
    <iframe
      ref={(element) => (frame = element)}
      class="message-preview-frame"
      title={props.title}
      sandbox="allow-same-origin"
      referrerpolicy="no-referrer"
      srcdoc={chatHtmlPreviewDocument(props.html, { chatText: true })}
      style={props.fill || height() === undefined ? undefined : `--message-preview-height: ${height()}px`}
      data-viewport-sized={!props.fill && viewportSized() ? "" : undefined}
      onLoad={() => {
        pageBeforeFrameGrew = undefined;
        setViewportSized(false);
        observePage();
        applyChatText();
        frame?.contentDocument?.addEventListener("click", openLink);
      }}
    />
  );
}

function fragmentId(fragment: string): string {
  try {
    return decodeURIComponent(fragment);
  } catch {
    return fragment;
  }
}
