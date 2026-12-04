import { Button, SeekSlider, Volume1, Volume2, VolumeX } from "@openbot/ui";
import { createEffect, createSignal, onCleanup } from "solid-js";
import { useText } from "../../text";
import {
  applyVideoVolume,
  audibleVolume,
  currentVideoVolume,
  setVideoVolume,
  toggleVideoMute,
  videoVolume,
  wheelVolumeStep,
} from "./video-volume";

const VOLUME_STEP = 0.05;
/** A wheel burst ends after this rest; a burst that ends at 0 unmutes back to where it began. */
const WHEEL_REST_MS = 400;

/**
 * Fork (docs/fork/FEATURES.md #192 "Video volume slider"): the speaker of a video's bar. A click mutes or
 * unmutes; a hover or keyboard focus shows a volume slider beside it (above it in a narrow bar); the wheel
 * over either sets the volume. The volume is shared by every video and kept over a restart.
 */
export function VideoVolumeControl(props: { video: HTMLVideoElement | undefined; disabled?: boolean | undefined }) {
  const { t, format } = useText();
  const [adjusting, setAdjusting] = createSignal(false);
  createEffect(
    () => [props.video, videoVolume()] as const,
    ([video, volume]) => {
      if (video) applyVideoVolume(video, volume);
    },
  );

  const shown = () => audibleVolume(videoVolume());
  const level = () => {
    const value = shown();
    if (value <= 0) return "muted";
    return value < 0.5 ? "low" : "high";
  };

  // The level a drag or a key press started from: a gesture that ends at 0 keeps it for unmute.
  let gestureStart: number | undefined;
  const startGesture = () => {
    gestureStart ??= currentVideoVolume().level;
  };
  const endGesture = () => {
    gestureStart = undefined;
  };
  const onPointerDown = () => {
    startGesture();
    setAdjusting(true);
    const release = () => {
      document.removeEventListener("pointerup", release, true);
      document.removeEventListener("pointercancel", release, true);
      setAdjusting(false);
      endGesture();
    };
    document.addEventListener("pointerup", release, true);
    document.addEventListener("pointercancel", release, true);
  };

  let wheelStart: number | undefined;
  let wheelTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(wheelTimer));
  const onWheel = (event: WheelEvent) => {
    if (props.disabled || event.ctrlKey || event.metaKey) return;
    // The wheel sets the volume here: it does not scroll the chat or move a workflow canvas.
    event.preventDefault();
    event.stopPropagation();
    const step = wheelVolumeStep(event);
    if (step === 0) return;
    wheelStart ??= currentVideoVolume().level;
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => {
      wheelStart = undefined;
    }, WHEEL_REST_MS);
    setVideoVolume(audibleVolume(currentVideoVolume()) + step, wheelStart);
  };

  return (
    <div class="media-volume" data-adjusting={adjusting() ? "" : undefined} onWheel={onWheel}>
      <div
        class="media-volume-pop"
        // Capture: the thumb stops its own press, and a drag that leaves the slider keeps it shown.
        ref={(element) => element.addEventListener("pointerdown", onPointerDown, true)}
      >
        <SeekSlider
          class="media-volume-slider"
          label={t("chat.video.volume")}
          value={shown()}
          maxValue={1}
          step={VOLUME_STEP}
          disabled={props.disabled}
          formatValue={(value) => format.percent(value, { maximumFractionDigits: 0 })}
          onChange={(value) => {
            startGesture();
            setVideoVolume(value, gestureStart);
          }}
          // Each step was set as it came; the end only closes the gesture (its value can be a frame old).
          onChangeEnd={() => {
            if (!adjusting()) endGesture();
          }}
        >
          <span class="media-volume-fill" style={{ "--media-volume": `${shown() * 100}%` }} aria-hidden="true" />
        </SeekSlider>
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        type="button"
        class="media-volume-button"
        data-level={level()}
        aria-label={videoVolume().muted ? t("chat.video.unmute") : t("chat.video.mute")}
        aria-pressed={videoVolume().muted ? "true" : "false"}
        disabled={props.disabled}
        onClick={() => toggleVideoMute()}
      >
        {level() === "muted" ? (
          <VolumeX aria-hidden="true" />
        ) : level() === "low" ? (
          <Volume1 aria-hidden="true" />
        ) : (
          <Volume2 aria-hidden="true" />
        )}
      </Button>
    </div>
  );
}
