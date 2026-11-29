import { prefersReducedMotion } from "@openbot/ui/utils";
import { createSignal, onSettled } from "solid-js";
import { useText } from "../../text";
import { type Camera, DOUBLE_CLICK_ZOOM, MAX_SCALE, WHEEL_ZOOM_RATE, ZOOM_STEP, ZoomControls } from "./ZoomControls";

const KEY_STEP = 48;
const FIT_MARGIN = 24;
const RASTER_DELAY_MS = 160;
const RASTER_AFTER_SETTLE_MS = 280;
const RASTER_PIXEL_LIMIT = 32_000_000;
const RECT_STALE_MS = 300;

export function DiagramCanvas(props: { url: string; width?: number; height?: number; title: string }) {
  const { t } = useText();
  const [zoom, setZoom] = createSignal(1);
  let viewport: HTMLDivElement | undefined;
  let image: HTMLImageElement | undefined;
  let camera: Camera = { x: 0, y: 0, scale: 1 };
  let raster = 1;
  let natural = { width: props.width ?? 0, height: props.height ?? 0 };
  let viewSize = { width: 0, height: 0 };
  let viewOrigin = { left: 0, top: 0, at: Number.NEGATIVE_INFINITY };
  let frame: number | undefined;
  let animateNext = false;
  let rasterTimer: ReturnType<typeof setTimeout> | undefined;

  const view = () => viewSize;
  const fitScale = () => {
    const { width, height } = view();
    if (!natural.width || !natural.height) return 1;
    return Math.min((width - FIT_MARGIN * 2) / natural.width, (height - FIT_MARGIN * 2) / natural.height, 1);
  };
  const settled = (from: Camera): Camera => {
    const { width, height } = view();
    const scale = Math.min(Math.max(from.scale, Math.min(fitScale(), 1)), MAX_SCALE);
    const axis = (position: number, size: number, length: number) =>
      size <= length ? (length - size) / 2 : Math.min(Math.max(position, length - size - FIT_MARGIN), FIT_MARGIN);
    return { scale, x: axis(from.x, natural.width * scale, width), y: axis(from.y, natural.height * scale, height) };
  };
  const fitted = () => settled({ x: 0, y: 0, scale: fitScale() });
  const zoomAround = (scale: number, point: { x: number; y: number }): Camera => ({
    scale,
    x: point.x - ((point.x - camera.x) * scale) / camera.scale,
    y: point.y - ((point.y - camera.y) * scale) / camera.scale,
  });
  const centre = () => ({ x: view().width / 2, y: view().height / 2 });
  const rasterScale = (scale: number) => {
    const density = window.devicePixelRatio || 1;
    const area = natural.width * natural.height * density * density;
    return area > 0 ? Math.min(scale, Math.sqrt(RASTER_PIXEL_LIMIT / area)) : scale;
  };
  const paint = () => {
    if (!image) return;
    image.style.width = `${natural.width * raster}px`;
    image.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale / raster})`;
  };
  const rerasterize = () => {
    rasterTimer = undefined;
    const next = rasterScale(camera.scale);
    if (!image || Math.abs(next - raster) < 0.005) return;
    delete image.dataset.settling;
    raster = next;
    paint();
  };
  const commit = () => {
    frame = undefined;
    if (!image) return;
    const animate = animateNext && !prefersReducedMotion();
    animateNext = false;
    if (animate) image.dataset.settling = "";
    else delete image.dataset.settling;
    paint();
    setZoom(camera.scale);
    if (rasterTimer !== undefined) clearTimeout(rasterTimer);
    rasterTimer = setTimeout(rerasterize, animate ? RASTER_AFTER_SETTLE_MS : RASTER_DELAY_MS);
  };
  const move = (next: Camera, animate: boolean) => {
    camera = settled(next);
    animateNext ||= animate;
    frame ??= requestAnimationFrame(commit);
  };
  const zoomBy = (factor: number, point = centre()) => move(zoomAround(camera.scale * factor, point), true);
  const local = (event: MouseEvent) => {
    if (event.timeStamp - viewOrigin.at > RECT_STALE_MS && viewport) {
      const rect = viewport.getBoundingClientRect();
      viewOrigin = { left: rect.left, top: rect.top, at: event.timeStamp };
    } else {
      viewOrigin.at = event.timeStamp;
    }
    return { x: event.clientX - viewOrigin.left, y: event.clientY - viewOrigin.top };
  };

  onSettled(() => {
    const area = viewport;
    const picture = image;
    if (!area || !picture) return;
    let drag: { x: number; y: number; camera: Camera } | undefined;
    let placed = false;
    const place = () => {
      if (placed || !natural.width || !view().width) return;
      placed = true;
      camera = fitted();
      raster = rasterScale(camera.scale);
      paint();
      setZoom(camera.scale);
      picture.dataset.ready = "";
    };
    const onLoad = () => {
      if (!natural.width || !natural.height) natural = { width: picture.naturalWidth, height: picture.naturalHeight };
      place();
    };
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        move(zoomAround(camera.scale * Math.exp(-event.deltaY * WHEEL_ZOOM_RATE), local(event)), false);
        return;
      }
      const sideways = event.shiftKey && event.deltaX === 0 ? event.deltaY : event.deltaX;
      const down = event.shiftKey && event.deltaX === 0 ? 0 : event.deltaY;
      move({ ...camera, x: camera.x - sideways, y: camera.y - down }, false);
    };
    const onDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      area.setPointerCapture(event.pointerId);
      viewOrigin.at = Number.NEGATIVE_INFINITY;
      drag = { ...local(event), camera };
      area.dataset.dragging = "";
    };
    const onMove = (event: PointerEvent) => {
      if (!drag) return;
      const point = local(event);
      move({ ...drag.camera, x: drag.camera.x + point.x - drag.x, y: drag.camera.y + point.y - drag.y }, false);
    };
    const onUp = () => {
      drag = undefined;
      delete area.dataset.dragging;
    };
    const onResize = new ResizeObserver(([entry]) => {
      if (entry) viewSize = { width: entry.contentRect.width, height: entry.contentRect.height };
      viewOrigin.at = Number.NEGATIVE_INFINITY;
      if (placed) move(camera, false);
      else place();
    });
    picture.addEventListener("load", onLoad);
    if (natural.width && natural.height) place();
    else if (picture.complete && picture.naturalWidth) onLoad();
    area.addEventListener("wheel", onWheel, { passive: false });
    area.addEventListener("pointerdown", onDown);
    area.addEventListener("pointermove", onMove);
    area.addEventListener("pointerup", onUp);
    area.addEventListener("pointercancel", onUp);
    onResize.observe(area);
    return () => {
      picture.removeEventListener("load", onLoad);
      area.removeEventListener("wheel", onWheel);
      area.removeEventListener("pointerdown", onDown);
      area.removeEventListener("pointermove", onMove);
      area.removeEventListener("pointerup", onUp);
      area.removeEventListener("pointercancel", onUp);
      onResize.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (rasterTimer !== undefined) clearTimeout(rasterTimer);
    };
  });

  return (
    <div class="message-preview-canvas">
      <div
        ref={(element) => (viewport = element)}
        class="message-preview-canvas-viewport"
        role="application"
        aria-label={t("chat.preview.canvasLabel", { title: props.title })}
        tabindex="0"
        onDblClick={(event: MouseEvent) => {
          if (camera.scale > fitScale() * 1.05) move(fitted(), true);
          else move(zoomAround(Math.min(fitScale() * DOUBLE_CLICK_ZOOM, MAX_SCALE), local(event)), true);
        }}
        onKeyDown={(event: KeyboardEvent) => {
          const step = {
            ArrowLeft: [KEY_STEP, 0],
            ArrowRight: [-KEY_STEP, 0],
            ArrowUp: [0, KEY_STEP],
            ArrowDown: [0, -KEY_STEP],
          }[event.key];
          if (step) move({ ...camera, x: camera.x + (step[0] ?? 0), y: camera.y + (step[1] ?? 0) }, true);
          else if (event.key === "+" || event.key === "=") zoomBy(ZOOM_STEP);
          else if (event.key === "-") zoomBy(1 / ZOOM_STEP);
          else if (event.key === "0") move(fitted(), true);
          else return;
          event.preventDefault();
        }}
      >
        <img
          ref={(element) => (image = element)}
          class="message-preview-canvas-image"
          src={props.url}
          width={props.width}
          height={props.height}
          alt={props.title}
          decoding="async"
          draggable={false}
        />
      </div>
      <ZoomControls
        class="message-preview-zoom"
        levelClass="message-preview-zoom-level"
        zoom={zoom()}
        onZoomOut={() => zoomBy(1 / ZOOM_STEP)}
        onFit={() => move(fitted(), true)}
        onZoomIn={() => zoomBy(ZOOM_STEP)}
      />
    </div>
  );
}
