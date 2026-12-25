import {
  attachmentFileExtension,
  attachmentMimeTypeForName,
  playableMediaKind,
} from "@openbot/contracts/attachment-files";
import { type AttachmentSummary, canPreviewAttachment } from "@openbot/contracts/ipc";
import {
  AudioLines,
  Button,
  Download,
  ExternalLink,
  FileNameText,
  FileText,
  Film,
  FolderOpen,
  LabelTooltip,
  LabelTooltipTrigger,
  Play,
  RadialProgress,
  RefreshCw,
  Stop,
  TextQuote,
} from "@openbot/ui";
import { createEffect, createSignal, For, Match, onSettled, Show, Switch, untrack } from "solid-js";
import { useText } from "../../text";
import { attachmentReferenceTone } from "./AttachmentReference";
import { watchChildButtons } from "./bubble-holds";
import { visibleFileName } from "./FileReference";
import { MediaFilePreview } from "./MediaFilePreview";
import type { VideoStageMenu } from "./VideoStage";
import { resetVideoCardWidth, startVideoCardResize, videoCardFreeSide } from "./video-card-width";

export interface AttachmentMediaSource {
  url(attachmentId: string): string | undefined;
  load(attachment: AttachmentSummary, limit?: "thumbnail" | "generated"): Promise<boolean>;
  thumbnailLimit: number;
  thumbnailLimitFor?(attachment: AttachmentSummary): number;
  generatedImageLimit: number;
  mediaLimit: number;
}

export function thumbnailLimitFor(source: AttachmentMediaSource, attachment: AttachmentSummary): number {
  return source.thumbnailLimitFor?.(attachment) ?? source.thumbnailLimit;
}

export type AttachmentDownloadState = { phase: "downloading"; received: number; total: number } | { phase: "failed" };

export interface AttachmentDownloads {
  state(attachmentId: string): AttachmentDownloadState | undefined;
  stop?: ((attachment: AttachmentSummary) => void) | undefined;
  retry(attachment: AttachmentSummary): void;
}

export const REMOTE_PREVIEW_URL = /^openbot-remote-attachment:/;

export function AttachmentCards(props: {
  attachments: AttachmentSummary[];
  mediaSource?: AttachmentMediaSource | undefined;
  downloads?: AttachmentDownloads | undefined;
  onPreview: (attachment: AttachmentSummary, origin: HTMLElement) => void;
  onAction: (attachment: AttachmentSummary, action: "open" | "reveal" | "download") => void;
  /** Fork (docs/fork/FEATURES.md #128): quote the file in the message box, to answer about it. */
  onQuote?: ((attachment: AttachmentSummary) => void) | undefined;
}) {
  const { t, format } = useText();
  const [missing, setMissing] = createSignal<ReadonlySet<string>>(new Set());
  // Fork (docs/fork/FEATURES.md #128): a fast second click on Quote does not add a second chip.
  let lastQuote = { id: "", at: 0 };
  const quote = (attachment: AttachmentSummary) => {
    const now = Date.now();
    if (lastQuote.id === attachment.id && now - lastQuote.at < 1_000) return;
    lastQuote = { id: attachment.id, at: now };
    props.onQuote?.(attachment);
  };
  const mediaKind = (attachment: AttachmentSummary) =>
    playableMediaKind(attachment.mimeType || attachmentMimeTypeForName(attachment.name));
  const isMissing = (attachment: AttachmentSummary) => missing().has(attachment.id);
  const markMissing = (attachment: AttachmentSummary) => setMissing((current) => new Set(current).add(attachment.id));
  const [loadingMedia, setLoadingMedia] = createSignal<ReadonlySet<string>>(new Set());
  const [playRequested, setPlayRequested] = createSignal<ReadonlySet<string>>(new Set());
  const started = (attachment: AttachmentSummary) => {
    if (!playRequested().has(attachment.id)) return;
    setPlayRequested((current) => {
      const next = new Set(current);
      next.delete(attachment.id);
      return next;
    });
  };
  const [unplayable, setUnplayable] = createSignal<ReadonlySet<string>>(new Set());
  const markUnplayable = (attachment: AttachmentSummary) =>
    setUnplayable((current) => new Set(current).add(attachment.id));
  const sourceUrl = (attachment: AttachmentSummary) =>
    attachment.previewUrl ? undefined : props.mediaSource?.url(attachment.id);
  const imageUrl = (attachment: AttachmentSummary) => attachment.previewUrl ?? sourceUrl(attachment);
  const canLoadMedia = (attachment: AttachmentSummary) =>
    !attachment.previewUrl &&
    Boolean(mediaKind(attachment)) &&
    props.mediaSource !== undefined &&
    attachment.size <= props.mediaSource.mediaLimit &&
    !sourceUrl(attachment);
  const showsPlayer = (attachment: AttachmentSummary) =>
    !isMissing(attachment) &&
    (Boolean(imageUrl(attachment)) || (mediaKind(attachment) === "video" && canLoadMedia(attachment)));
  const showsVideo = (attachment: AttachmentSummary) =>
    mediaKind(attachment) === "video" && showsPlayer(attachment) && !unplayable().has(attachment.id);
  // Fork: the grip sets how many video tiles share a row, so it shows only when there are several.
  const videoTiles = () => props.attachments.filter(showsVideo).length;
  const download = (attachment: AttachmentSummary) => props.downloads?.state(attachment.id);
  const downloading = (attachment: AttachmentSummary) => {
    const state = download(attachment);
    return state?.phase === "downloading" ? state : undefined;
  };
  const percent = (state: { received: number; total: number }) =>
    state.total > 0 ? Math.min(100, Math.floor((state.received / state.total) * 100)) : 0;
  const status = (attachment: AttachmentSummary) => {
    if (isMissing(attachment)) return t("attachment.notFound");
    const state = download(attachment);
    if (state?.phase === "failed") return t("attachment.downloadFailed");
    if (state?.phase === "downloading")
      return t("attachment.downloadProgress", {
        received: format.fileSizeAmount(state.received, state.total),
        total: format.fileSize(state.total),
      });
    return format.fileSize(attachment.size);
  };
  const mediaPreload = (attachment: AttachmentSummary) => {
    if (mediaKind(attachment) === "video")
      return REMOTE_PREVIEW_URL.test(attachment.previewUrl ?? "") ? "none" : "metadata";
    return attachment.previewUrl ? "none" : "metadata";
  };
  const loadMedia = async (attachment: AttachmentSummary) => {
    const source = props.mediaSource;
    if (!source || loadingMedia().has(attachment.id)) return;
    setLoadingMedia((current) => new Set(current).add(attachment.id));
    try {
      if (await source.load(attachment)) setPlayRequested((current) => new Set(current).add(attachment.id));
      else markUnplayable(attachment);
    } finally {
      setLoadingMedia((current) => {
        const next = new Set(current);
        next.delete(attachment.id);
        return next;
      });
    }
  };

  return (
    <div class="message-attachments">
      <For each={props.attachments} keyed={(attachment) => attachment.id}>
        {(attachment) => {
          const previews = () => canPreviewAttachment(attachment());
          createEffect(
            () => {
              const source = props.mediaSource;
              if (!source || attachment().previewUrl || attachment().previewKind !== "image") return;
              if (attachment().size <= thumbnailLimitFor(source, attachment())) return source;
            },
            (source) => {
              if (source) void source.load(untrack(attachment));
            },
          );
          const [gripSide, setGripSide] = createSignal<"left" | "right">("right");
          let card: HTMLDivElement | undefined;
          onSettled(() => (card ? watchChildButtons(card) : undefined));
          const videoMenu = (): VideoStageMenu => {
            const actions = [
              { label: t("common.download"), onSelect: () => props.onAction(attachment(), "download") },
              { label: t("attachment.openFile"), onSelect: () => props.onAction(attachment(), "open") },
              // Fork (docs/fork/FEATURES.md #140): select the file in Finder without opening its app.
              { label: t("attachment.openInFinder"), onSelect: () => props.onAction(attachment(), "reveal") },
            ];
            if (props.onQuote) actions.push({ label: t("chat.selection.quote"), onSelect: () => quote(attachment()) });
            if (canPreviewAttachment(attachment()) && card) {
              const origin = card;
              actions.unshift({
                label: t("chat.preview.preview"),
                onSelect: () => props.onPreview(attachment(), origin),
              });
            }
            return {
              details: [visibleFileName(attachment().name), status(attachment())],
              actions,
            };
          };
          // Fork (docs/fork/FEATURES.md #128): answer about this file, like a quote of selected text.
          const quoteButton = () => (
            <Show when={props.onQuote}>
              <LabelTooltip content={t("chat.selection.quote")}>
                <LabelTooltipTrigger
                  as={Button}
                  variant="ghost"
                  type="button"
                  class="attachment-open-button attachment-quote-button"
                  aria-label={`${t("chat.selection.quote")} ${visibleFileName(attachment().name)}`}
                  onClick={() => quote(attachment())}
                >
                  <TextQuote />
                </LabelTooltipTrigger>
              </LabelTooltip>
            </Show>
          );
          const player = () => (
            <MediaFilePreview
              kind={mediaKind(attachment())}
              src={imageUrl(attachment())}
              name={visibleFileName(attachment().name)}
              class="attachment-media-player"
              preload={mediaPreload(attachment())}
              autoplay={playRequested().has(attachment().id)}
              attachmentId={attachment().id}
              loading={loadingMedia().has(attachment().id)}
              onLoad={() => void loadMedia(attachment())}
              onPlay={() => started(attachment())}
              onError={() => markUnplayable(attachment())}
              menu={videoMenu()}
              onDownload={() => props.onAction(attachment(), "download")}
            />
          );
          return (
            <div
              ref={card}
              class="message-attachment"
              data-media={mediaKind(attachment()) ?? undefined}
              data-player={showsVideo(attachment()) ? "video" : undefined}
              data-status={isMissing(attachment()) ? "missing" : undefined}
              data-download={download(attachment())?.phase}
              onPointerEnter={(event) => {
                // A tile of the grid fills its column, so its grip stays on the right, in the gap.
                if (mediaKind(attachment()) === "video" && !showsVideo(attachment()))
                  setGripSide(videoCardFreeSide(event.currentTarget));
              }}
            >
              <Show when={showsVideo(attachment())}>
                {player()}
                <div class="attachment-video-caption">
                  <span title={visibleFileName(attachment().name)}>{visibleFileName(attachment().name)}</span>
                  <small>{status(attachment())}</small>
                  {quoteButton()}
                </div>
              </Show>
              <Button
                variant="ghost"
                type="button"
                class="attachment-preview-button"
                disabled={isMissing(attachment()) || (!previews() && downloading(attachment()) !== undefined)}
                aria-label={t(previews() ? "attachment.preview" : "attachment.open", {
                  name: visibleFileName(attachment().name),
                })}
                data-attachment-id={attachment().id}
                data-cuelume-tap="open"
                onClick={(event) =>
                  previews() ? props.onPreview(attachment(), event.currentTarget) : props.onAction(attachment(), "open")
                }
              >
                <Show
                  when={attachment().previewKind === "image" && imageUrl(attachment()) && !isMissing(attachment())}
                  fallback={
                    <span
                      class="attachment-file-visual"
                      data-file-tone={attachmentReferenceTone(visibleFileName(attachment().name))}
                      aria-hidden="true"
                    >
                      <Show when={mediaKind(attachment())} fallback={<FileText />}>
                        <Show when={mediaKind(attachment()) === "audio"} fallback={<Film />}>
                          <AudioLines />
                        </Show>
                      </Show>
                    </span>
                  }
                >
                  <span
                    class="attachment-file-visual attachment-file-image"
                    data-file-tone={attachmentReferenceTone(visibleFileName(attachment().name))}
                  >
                    <img
                      src={imageUrl(attachment()) ?? ""}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      onError={() => {
                        if (attachment().previewUrl) markMissing(attachment());
                      }}
                    />
                  </span>
                </Show>
                <span class="attachment-file-copy">
                  <strong title={visibleFileName(attachment().name)}>
                    <FileNameText name={visibleFileName(attachment().name)} />
                  </strong>
                  <small>{status(attachment())}</small>
                </span>
              </Button>
              <Show when={!isMissing(attachment())}>
                {quoteButton()}
                <Show when={canLoadMedia(attachment()) && mediaKind(attachment()) === "audio"}>
                  <Button
                    variant="ghost"
                    type="button"
                    class="attachment-open-button"
                    aria-label={t("attachment.loadMedia", { name: visibleFileName(attachment().name) })}
                    disabled={loadingMedia().has(attachment().id)}
                    aria-busy={loadingMedia().has(attachment().id) ? "true" : undefined}
                    onClick={() => void loadMedia(attachment())}
                  >
                    <Play />
                  </Button>
                </Show>
                <Switch
                  fallback={
                    <Button
                      variant="ghost"
                      type="button"
                      class="attachment-open-button"
                      aria-label={t("attachment.download", { name: visibleFileName(attachment().name) })}
                      onClick={() => props.onAction(attachment(), "download")}
                    >
                      <Download />
                    </Button>
                  }
                >
                  <Match when={!props.downloads?.stop && downloading(attachment())}>
                    {(state) => (
                      <span class="attachment-download-progress">
                        <RadialProgress
                          class="attachment-download-ring"
                          value={percent(state())}
                          aria-label={t("attachment.download", { name: visibleFileName(attachment().name) })}
                        />
                      </span>
                    )}
                  </Match>
                  <Match when={downloading(attachment())}>
                    {(state) => (
                      <Button
                        variant="ghost"
                        type="button"
                        class="attachment-open-button attachment-download-stop"
                        aria-label={t("attachment.stopDownload", {
                          name: visibleFileName(attachment().name),
                          percent: String(percent(state())),
                        })}
                        onClick={() => props.downloads?.stop?.(attachment())}
                      >
                        <RadialProgress class="attachment-download-ring" value={percent(state())} aria-hidden="true">
                          <Stop />
                        </RadialProgress>
                      </Button>
                    )}
                  </Match>
                  <Match when={download(attachment())?.phase === "failed"}>
                    <Button
                      variant="ghost"
                      type="button"
                      class="attachment-open-button"
                      aria-label={t("attachment.retryDownload", { name: visibleFileName(attachment().name) })}
                      onClick={() => props.downloads?.retry(attachment())}
                    >
                      <RefreshCw />
                    </Button>
                  </Match>
                </Switch>
                <LabelTooltip content={t("attachment.openFile")}>
                  <LabelTooltipTrigger
                    as={Button}
                    variant="ghost"
                    type="button"
                    class="attachment-open-button"
                    aria-label={t("attachment.open", { name: visibleFileName(attachment().name) })}
                    disabled={downloading(attachment()) !== undefined}
                    onClick={() => props.onAction(attachment(), "open")}
                  >
                    <ExternalLink />
                  </LabelTooltipTrigger>
                </LabelTooltip>
                <LabelTooltip content={t("attachment.openInFinder")}>
                  <LabelTooltipTrigger
                    as={Button}
                    variant="ghost"
                    type="button"
                    class="attachment-open-button"
                    aria-label={t("attachment.openInFinderNamed", { name: visibleFileName(attachment().name) })}
                    disabled={downloading(attachment()) !== undefined}
                    onClick={() => props.onAction(attachment(), "reveal")}
                  >
                    <FolderOpen />
                  </LabelTooltipTrigger>
                </LabelTooltip>
              </Show>
              <Show when={showsPlayer(attachment()) && !showsVideo(attachment())}>{player()}</Show>
              {/* Fork: drag the edge to size every video card (Elias, 8 Nov 2026). In a grid of players it
                  sets the tile width, so the number of tiles in a row; one player already fills the column. */}
              <Show
                when={
                  mediaKind(attachment()) === "video" &&
                  !isMissing(attachment()) &&
                  (!showsVideo(attachment()) || videoTiles() > 1)
                }
              >
                <span
                  class="attachment-video-resize"
                  data-side={gripSide()}
                  aria-hidden="true"
                  title={t("attachment.resizeVideo")}
                  onPointerDown={startVideoCardResize}
                  onDblClick={resetVideoCardWidth}
                />
              </Show>
            </div>
          );
        }}
      </For>
    </div>
  );
}

export function fileBadge(attachment: AttachmentSummary): string {
  if (attachment.previewKind === "pdf") return "PDF";
  if (attachment.previewKind === "text") return "TXT";
  return attachmentFileExtension(attachment.name)?.slice(0, 4).toUpperCase() || "FILE";
}
