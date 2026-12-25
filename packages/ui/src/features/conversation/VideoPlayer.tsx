import { Button, Download, Maximize2, Minimize2, Pause, Play, SeekSlider, Spinner } from "@openbot/ui";
import type { JSX } from "@solidjs/web";
import { createSignal, createStore, onCleanup, Show } from "solid-js";
import { useText } from "../../text";
import { mediaCrossOrigin } from "./media-origin";
import { PlaybackSpeedControl } from "./PlaybackSpeedControl";
import { VideoVolumeControl } from "./VideoVolumeControl";
import {
  VideoReviewCommentButton,
  VideoReviewLayer,
  VideoReviewMarkers,
  VideoReviewSteps,
  VideoReviewTimecode,
} from "./video-review/VideoReview";
import { useVideoReview, type VideoReviewSource } from "./video-review/video-review-context";
import { createVideoReviewSession } from "./video-review/video-review-session";
import { startVideoScrub, type VideoScrub } from "./video-scrub";

const SEEK_STEP_SECONDS = 1 / 30;
const PLAYBACK_SPEEDS: readonly number[] = [1, 1.5, 2, 0.5];

export interface VideoPlayerProps {
  src: string | undefined;
  label: string;
  durationSeconds?: number | undefined;
  autoplay?: boolean | undefined;
  preload?: "none" | "metadata" | undefined;
  loading?: boolean | undefined;
  onLoad?: (() => void) | undefined;
  onMetadata?: ((video: HTMLVideoElement) => void) | undefined;
  onPlay?: (() => void) | undefined;
  onError?: (() => void) | undefined;
  ref?: ((video: HTMLVideoElement) => void) | undefined;
  fullControls?: boolean | undefined;
  speed?: "bar" | "stage" | undefined;
  onDownload?: (() => void) | undefined;
  /** Fork (docs/fork/FEATURES.md, "video-comments"): the chat attachment, to comment on its frames in full screen. */
  review?: VideoReviewSource | undefined;
  children?: JSX.Element;
}

/** Fork (video-comments): app attachment videos load with CORS, so a commented frame can be exported. */
const CORS_VIDEO_URL = /^(?:openbot-attachment|openbot-remote-attachment|blob):/u;

interface VideoPlayerState {
  playing: boolean;
  time: number;
  duration: number;
  dragged: number | null;
  fullScreen: boolean;
  buffering: boolean;
  speed: number;
}

export function VideoPlayer(props: VideoPlayerProps) {
  const { t, format } = useText();
  const [player, setPlayer] = createStore<VideoPlayerState>({
    playing: false,
    time: 0,
    duration: 0,
    dragged: null,
    fullScreen: false,
    buffering: false,
    speed: 1,
  });
  let video: HTMLVideoElement | undefined;
  const [videoElement, setVideoElement] = createSignal<HTMLVideoElement>();
  let frame: HTMLDivElement | undefined;
  let scrub: VideoScrub | null = null;

  const clock = (seconds: number) => {
    const whole = Math.max(0, Math.round(seconds));
    return t("chat.voice.duration", { minutes: Math.floor(whole / 60), seconds: String(whole % 60).padStart(2, "0") });
  };
  const length = () => player.duration || props.durationSeconds || 0;
  const elapsed = () => player.dragged ?? player.time;
  const setPlaying = (playing: boolean) =>
    setPlayer((state) => {
      state.playing = playing;
      if (!playing) state.buffering = false;
    });
  const setBuffering = (buffering: boolean) =>
    setPlayer((state) => {
      state.buffering = buffering;
    });
  const waiting = () => player.playing && player.buffering;

  const toggle = () => {
    if (!props.src) {
      if (!props.loading) props.onLoad?.();
      return;
    }
    if (!video) return;
    if (video.paused) void video.play().catch(() => undefined);
    else video.pause();
  };

  const applySpeed = (element: HTMLVideoElement, speed: number) => {
    element.defaultPlaybackRate = speed;
    element.playbackRate = speed;
  };
  const cycleSpeed = () => {
    const index = PLAYBACK_SPEEDS.indexOf(player.speed);
    const next = PLAYBACK_SPEEDS[(index + 1) % PLAYBACK_SPEEDS.length] ?? 1;
    setPlayer((state) => {
      state.speed = next;
    });
    if (video) applySpeed(video, next);
  };
  const speedValue = () => format.number(player.speed);

  const toggleFullScreen = () => {
    if (!frame) return;
    if (frame.matches(":popover-open")) frame.hidePopover();
    else frame.showPopover();
  };
  const onEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    frame?.hidePopover();
  };
  onCleanup(() => window.removeEventListener("keydown", onEscape));
  // Fork (docs/fork/FEATURES.md, "video-comments"): frame comments and drawing in full screen.
  const reviewApi = useVideoReview();
  const reviewing = () => Boolean(player.fullScreen && props.src && props.review && reviewApi?.available());
  const review = createVideoReviewSession({
    api: () => reviewApi,
    source: () => props.review,
    src: () => props.src,
    video: videoElement,
    dragged: () => player.dragged,
    duration: length,
  });
  const compose = () => void review.compose();

  return (
    <div
      ref={frame}
      class="media-generation-player"
      data-playing={player.playing ? "" : undefined}
      data-review={reviewing() ? "" : undefined}
      tabindex={player.fullScreen ? -1 : undefined}
      aria-busy={waiting() || props.loading ? "true" : undefined}
      popover="manual"
      onToggle={(event) => {
        const open = event.newState === "open";
        if (open) window.addEventListener("keydown", onEscape);
        else window.removeEventListener("keydown", onEscape);
        setPlayer((state) => {
          state.fullScreen = open;
        });
      }}
    >
      <Show when={props.src}>
        {(url) => (
          <video
            ref={(element) => {
              video = element;
              setVideoElement(element);
              applySpeed(element, player.speed);
              props.ref?.(element);
            }}
            crossorigin={props.review && CORS_VIDEO_URL.test(url()) ? "anonymous" : mediaCrossOrigin(url())}
            src={url()}
            playsinline
            preload={props.preload ?? "metadata"}
            autoplay={props.autoplay}
            aria-label={props.label}
            onPlay={() => {
              setPlaying(true);
              props.onPlay?.();
            }}
            onPause={() => {
              if (!scrub) setPlaying(false);
            }}
            onEnded={() => setPlaying(false)}
            onWaiting={() => setBuffering(true)}
            onPlaying={() => setBuffering(false)}
            onCanPlay={() => setBuffering(false)}
            onTimeUpdate={(event) => {
              const time = event.currentTarget.currentTime;
              setPlayer((state) => {
                state.time = time;
              });
            }}
            onLoadedMetadata={(event) => {
              applySpeed(event.currentTarget, player.speed);
              const { duration } = event.currentTarget;
              setPlayer((state) => {
                if (Number.isFinite(duration)) state.duration = duration;
              });
              props.onMetadata?.(event.currentTarget);
            }}
            onError={() => {
              setBuffering(false);
              props.onError?.();
            }}
          >
            <track kind="captions" />
          </video>
        )}
      </Show>
      <Show when={!player.playing}>
        <Button
          variant="ghost"
          type="button"
          class="media-generation-play"
          aria-label={t("chat.video.play")}
          aria-busy={props.loading ? "true" : undefined}
          disabled={props.loading}
          onClick={toggle}
        >
          <Show when={props.loading} fallback={<Play aria-hidden="true" />}>
            <Spinner />
          </Show>
        </Button>
      </Show>
      <Show when={waiting()}>
        <span class="media-generation-wait">
          <Spinner label={t("common.loading")} />
        </span>
      </Show>
      <div class="media-generation-bar">
        <Button
          variant="ghost"
          size="icon-sm"
          type="button"
          aria-label={player.playing ? t("chat.video.pause") : t("chat.video.play")}
          disabled={props.loading}
          onClick={toggle}
        >
          {player.playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
        </Button>
        <Show when={reviewing()}>
          <VideoReviewSteps session={review} />
        </Show>
        <SeekSlider
          class="media-generation-seek"
          label={t("chat.video.position")}
          value={elapsed()}
          maxValue={length()}
          step={SEEK_STEP_SECONDS}
          disabled={!props.src || player.duration <= 0}
          formatValue={(seconds) =>
            t("chat.voice.positionValue", { elapsed: clock(seconds), duration: clock(length()) })
          }
          onChange={(seconds) => {
            setPlayer((state) => {
              state.dragged = seconds;
            });
            if (!video) return;
            scrub ??= startVideoScrub(video);
            scrub.move(seconds);
          }}
          onChangeEnd={(seconds) => {
            setPlayer((state) => {
              state.dragged = null;
              state.time = seconds;
            });
            if (scrub) {
              const ending = scrub;
              scrub = null;
              ending.end(seconds);
            } else if (video) video.currentTime = seconds;
          }}
        >
          <span
            class="media-generation-seek-fill"
            style={{ "--media-generation-seek": `${length() > 0 ? (elapsed() / length()) * 100 : 0}%` }}
            aria-hidden="true"
          />
          <Show when={reviewing()}>
            <VideoReviewMarkers session={review} duration={length()} />
          </Show>
        </SeekSlider>
        <Show
          when={reviewing()}
          fallback={
            <span class="media-generation-time" aria-hidden="true">
              {t("chat.video.time", { elapsed: clock(elapsed()), duration: clock(length()) })}
            </span>
          }
        >
          <VideoReviewTimecode session={review} />
          <VideoReviewCommentButton session={review} onCompose={compose} />
        </Show>
        <Show when={props.speed === "bar" || (props.speed === "stage" && player.fullScreen)}>
          <PlaybackSpeedControl video={videoElement()} />
        </Show>
        <Show when={!props.speed}>
          {" "}
          <Button
            variant="ghost"
            size="xs"
            type="button"
            class="media-generation-speed"
            aria-label={t("chat.voice.speedLabel", { speed: speedValue() })}
            title={t("chat.voice.speed")}
            disabled={!props.src}
            onClick={cycleSpeed}
          >
            {t("chat.voice.speedValue", { speed: speedValue() })}
          </Button>
        </Show>{" "}
        <Show when={props.fullControls}>
          {/* Fork (docs/fork/FEATURES.md #192 "Video volume slider"): mute plus a volume slider, kept for every video. */}
          <VideoVolumeControl video={videoElement()} disabled={!props.src} />
          <Button
            variant="ghost"
            size="icon-sm"
            type="button"
            aria-label={player.fullScreen ? t("chat.visual.exitFullScreen") : t("chat.visual.fullScreen")}
            disabled={!props.src}
            onClick={toggleFullScreen}
          >
            {player.fullScreen ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
          </Button>
        </Show>
        <Show when={props.onDownload}>
          {(download) => (
            <Button
              variant="ghost"
              size="icon-sm"
              type="button"
              aria-label={t("attachment.download", { name: props.label })}
              onClick={() => download()()}
            >
              <Download aria-hidden="true" />
            </Button>
          )}
        </Show>
        {props.children}
      </div>
      <Show when={reviewing()}>
        <VideoReviewLayer session={review} video={videoElement()} playing={player.playing} host={frame} />
      </Show>
    </div>
  );
}
