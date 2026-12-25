import { type ChartMarks, readChartMarks } from "./chart-marks";
import { cubicBezier } from "./chart-motion";

type Grain = Readonly<{
  x: number;
  y: number;
  dx: number;
  dy: number;
  size: number;
  lands: number;
  flight: number;
  sparkle: number;
  phase: number;
}>;

type Spot = Readonly<{ x: number; y: number; at: number; weight: number }>;

type Stage = Readonly<{
  marks: ChartMarks;
  grains: ReadonlyMap<string, readonly Grain[]>;
  sharp: CanvasRenderingContext2D;
  glow: CanvasRenderingContext2D | null;
}>;

const BLEED = 56;
const LEAD_MS = 260;
const DRAW_MS = 1500;
const LINGER_MS = 800;
const TOTAL_MS = LEAD_MS + DRAW_MS + LINGER_MS;
const SOFT_EDGE = 0.03;
const VISIBLE_SHARE = 0.35;
const VISIBLE_STEPS = Array.from({ length: 21 }, (_, step) => (step * VISIBLE_SHARE) / 20);
const LAYOUT_FRAMES = 240;
const GLOW_RATIO = 0.5;
const PIXEL_STEP = 2;
const MIN_GRAINS = 1800;
const MAX_GRAINS = 6500;
const COLOR_STEP = 24;
const INVERSE_STEPS = 14;
const drawEase = cubicBezier(0.6, 0, 0.25, 1);

const clamp = (value: number) => Math.min(1, Math.max(0, value));
const smooth = (value: number) => {
  const t = clamp(value);
  return t * t * (3 - 2 * t);
};

function frontAt(elapsed: number): number {
  return drawEase(clamp((elapsed - LEAD_MS) / DRAW_MS)) * (1 + SOFT_EDGE);
}

function frontTime(order: number): number {
  let low = 0;
  let high = 1;
  for (let step = 0; step < INVERSE_STEPS; step += 1) {
    const middle = (low + high) / 2;
    if (drawEase(middle) < order) low = middle;
    else high = middle;
  }
  return LEAD_MS + low * DRAW_MS;
}

function orderAt(marks: ChartMarks, x: number, y: number): number {
  if (marks.shape === "across") return clamp((x - marks.left) / Math.max(1, marks.right - marks.left));
  if (marks.shape === "outward") return clamp(Math.hypot(x - marks.centerX, y - marks.centerY) / marks.radius);
  const turn = (Math.atan2(y - marks.centerY, x - marks.centerX) - marks.startAngle) / (Math.PI * 2);
  return turn - Math.floor(turn);
}

function inkSpots(pixels: Uint8ClampedArray, marks: ChartMarks): Spot[] {
  const ratio = marks.picture.width / marks.width;
  const spots: Spot[] = [];
  for (let y = 0; y < marks.height; y += PIXEL_STEP)
    for (let x = 0; x < marks.width; x += PIXEL_STEP) {
      const at = (Math.floor(y * ratio) * marks.picture.width + Math.floor(x * ratio)) * 4;
      const alpha = (pixels[at + 3] ?? 0) / 255;
      if (alpha >= 0.05) spots.push({ x, y, at, weight: alpha * alpha });
    }
  return spots;
}

function grainColor(pixels: Uint8ClampedArray, at: number): string {
  const channel = (slot: number) => Math.round((pixels[at + slot] ?? 255) / COLOR_STEP) * COLOR_STEP;
  const alpha = (pixels[at + 3] ?? 255) / 255;
  return `rgb(${channel(0)} ${channel(1)} ${channel(2)} / ${alpha > 0.6 ? 1 : 0.55})`;
}

function grainFor(marks: ChartMarks, spot: Spot): Grain {
  const angle = Math.random() * Math.PI * 2;
  const distance = 26 + Math.random() ** 2 * 130;
  return {
    x: spot.x + Math.random() * PIXEL_STEP,
    y: spot.y + Math.random() * PIXEL_STEP,
    dx: Math.cos(angle) * distance,
    dy: Math.sin(angle) * distance,
    size: 0.9 + Math.random() ** 3 * 1.9,
    lands: frontTime(orderAt(marks, spot.x, spot.y)) + Math.random() * 90,
    flight: 520 + Math.random() * 720,
    sparkle: 120 + Math.random() * 620,
    phase: Math.random() * Math.PI * 2,
  };
}

function pickGrains(marks: ChartMarks): Map<string, Grain[]> {
  const { picture } = marks;
  const groups = new Map<string, Grain[]>();
  const pixels = picture.getContext("2d")?.getImageData(0, 0, picture.width, picture.height).data;
  if (!pixels) return groups;
  const spots = inkSpots(pixels, marks);
  const weight = spots.reduce((sum, spot) => sum + spot.weight, 0);
  const wanted = Math.min(MAX_GRAINS, Math.max(MIN_GRAINS, weight * 1.1));
  for (const spot of spots)
    for (let left = (spot.weight * wanted) / weight; left > 0; left -= 1) {
      if (Math.random() > left) continue;
      const color = grainColor(pixels, spot.at);
      const group = groups.get(color);
      if (group) group.push(grainFor(marks, spot));
      else groups.set(color, [grainFor(marks, spot)]);
    }
  return groups;
}

function frontGradient(context: CanvasRenderingContext2D, marks: ChartMarks, front: number): CanvasGradient {
  const { centerX, centerY } = marks;
  const gradient = {
    across: () => context.createLinearGradient(marks.left, 0, marks.right, 0),
    outward: () => context.createRadialGradient(centerX, centerY, 0, centerX, centerY, marks.radius),
    around: () => context.createConicGradient(marks.startAngle, centerX, centerY),
  }[marks.shape]();
  gradient.addColorStop(clamp(front - SOFT_EDGE), "rgb(0 0 0 / 1)");
  gradient.addColorStop(clamp(front), `rgb(0 0 0 / ${clamp((front - 1) / SOFT_EDGE)})`);
  return gradient;
}

function clearLayer(context: CanvasRenderingContext2D, marks: ChartMarks): void {
  context.globalAlpha = 1;
  context.globalCompositeOperation = "source-over";
  context.clearRect(-BLEED, -BLEED, marks.width + BLEED * 2, marks.height + BLEED * 2);
}

function paintPicture({ marks, sharp }: Stage, front: number): void {
  if (front <= 0) return;
  sharp.drawImage(marks.picture, 0, 0, marks.width, marks.height);
  sharp.globalCompositeOperation = "destination-in";
  sharp.fillStyle = frontGradient(sharp, marks, front);
  sharp.fillRect(-BLEED, -BLEED, marks.width + BLEED * 2, marks.height + BLEED * 2);
}

function paintGrains({ grains, sharp, glow }: Stage, elapsed: number): void {
  sharp.globalCompositeOperation = glow ? "lighter" : "source-over";
  if (glow) glow.globalCompositeOperation = "lighter";
  for (const [color, group] of grains) {
    sharp.fillStyle = color;
    if (glow) glow.fillStyle = color;
    for (const grain of group) {
      const start = grain.lands - grain.flight;
      if (elapsed < start || elapsed > grain.lands + grain.sparkle) continue;
      const flown = clamp((elapsed - start) / grain.flight);
      const away = (1 - flown) ** 2.4;
      const cos = Math.cos(away * 1.5);
      const sin = Math.sin(away * 1.5);
      const wobble = Math.sin(elapsed / 130 + grain.phase) * 6 * away;
      const x = grain.x + (grain.dx * cos - grain.dy * sin) * away + wobble;
      const y = grain.y + (grain.dx * sin + grain.dy * cos) * away - wobble;
      const left = 1 - clamp((elapsed - grain.lands) / grain.sparkle);
      const twinkle = 0.65 + 0.35 * Math.sin(elapsed / 60 + grain.phase);
      sharp.globalAlpha = smooth(flown * 3) * left * twinkle;
      sharp.fillRect(x - grain.size / 2, y - grain.size / 2, grain.size, grain.size);
      if (!glow || grain.size <= 1.5) continue;
      glow.globalAlpha = 0.5 * smooth(flown * 2) * left;
      glow.fillRect(x - grain.size, y - grain.size, grain.size * 2, grain.size * 2);
    }
  }
}

function addLayer(
  host: HTMLElement,
  plot: HTMLElement,
  marks: ChartMarks,
  name: "glow" | "sharp",
  ratio: number,
): CanvasRenderingContext2D | null {
  const outer = host.getBoundingClientRect();
  const inner = plot.getBoundingClientRect();
  const canvas = document.createElement("canvas");
  canvas.className = `openbot-chart-dust-${name}`;
  canvas.setAttribute("aria-hidden", "true");
  canvas.width = Math.round((marks.width + BLEED * 2) * ratio);
  canvas.height = Math.round((marks.height + BLEED * 2) * ratio);
  canvas.style.left = `${inner.left - outer.left - BLEED}px`;
  canvas.style.top = `${inner.top - outer.top - BLEED}px`;
  canvas.style.width = `${marks.width + BLEED * 2}px`;
  canvas.style.height = `${marks.height + BLEED * 2}px`;
  const context = canvas.getContext("2d");
  context?.setTransform(ratio, 0, 0, ratio, BLEED * ratio, BLEED * ratio);
  host.append(canvas);
  return context;
}

async function drawnPlot(host: HTMLElement): Promise<HTMLElement | null> {
  for (let frame = 0; frame < LAYOUT_FRAMES; frame += 1) {
    const plot = host.querySelector<HTMLElement>(".openbot-chart-plot");
    if (plot?.querySelector("svg")) return plot;
    await new Promise(requestAnimationFrame);
  }
  return null;
}

function isInView({ intersectionRatio, intersectionRect, rootBounds }: IntersectionObserverEntry): boolean {
  return (
    intersectionRatio >= VISIBLE_SHARE ||
    (rootBounds !== null && rootBounds.height > 0 && intersectionRect.height >= rootBounds.height * VISIBLE_SHARE)
  );
}

export function playChartDust(host: HTMLElement): () => void {
  let frame = 0;
  let ended = false;
  let marks: ChartMarks | null = null;
  let resized: ResizeObserver | undefined;

  const showMarks = () => {
    for (const element of marks?.elements ?? []) element.style.removeProperty("visibility");
    marks = null;
  };

  const end = () => {
    ended = true;
    cancelAnimationFrame(frame);
    seen.disconnect();
    resized?.disconnect();
    showMarks();
    delete host.dataset.waiting;
    for (const layer of host.querySelectorAll(":scope > canvas")) layer.remove();
  };

  const run = (stage: Stage) => {
    const startedAt = performance.now();
    const tick = (time: number) => {
      const elapsed = time - startedAt;
      if (elapsed >= TOTAL_MS) {
        end();
        return;
      }
      const front = frontAt(elapsed);
      clearLayer(stage.sharp, stage.marks);
      if (stage.glow) clearLayer(stage.glow, stage.marks);
      if (front >= 1 + SOFT_EDGE) showMarks();
      else paintPicture(stage, front);
      paintGrains(stage, elapsed);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  };

  const play = async (plot: HTMLElement) => {
    const read = await readChartMarks(plot);
    if (ended) return;
    if (!read) {
      end();
      return;
    }
    const dark = document.documentElement.dataset.openbotColorScheme !== "light";
    const glow = dark ? addLayer(host, plot, read, "glow", GLOW_RATIO) : null;
    const sharp = addLayer(host, plot, read, "sharp", window.devicePixelRatio || 1);
    if (!sharp) {
      end();
      return;
    }
    marks = read;
    for (const element of read.elements) element.style.setProperty("visibility", "hidden");
    delete host.dataset.waiting;
    resized = new ResizeObserver(() => {
      const box = plot.getBoundingClientRect();
      if (Math.abs(box.width - read.width) > 1 || Math.abs(box.height - read.height) > 1) end();
    });
    resized.observe(plot);
    run({ marks: read, grains: pickGrains(read), sharp, glow });
  };

  const seen = new IntersectionObserver(
    (entries) => {
      const plot = entries.find(isInView)?.target;
      if (!(plot instanceof HTMLElement)) return;
      seen.disconnect();
      play(plot).catch(end);
    },
    { threshold: VISIBLE_STEPS },
  );
  const watch = async () => {
    const plot = await drawnPlot(host);
    if (ended) return;
    if (plot) seen.observe(plot);
    else end();
  };
  host.dataset.waiting = "";
  watch().catch(end);
  return end;
}
