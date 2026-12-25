type FrontShape = "across" | "around" | "outward";

export type ChartMarks = Readonly<{
  width: number;
  height: number;
  shape: FrontShape;
  startAngle: number;
  centerX: number;
  centerY: number;
  radius: number;
  left: number;
  right: number;
  elements: readonly SVGElement[];
  picture: HTMLCanvasElement;
}>;

const DRAWN = "path, rect, circle, line, ellipse, polygon, polyline, text";
const DEFINITIONS = "defs, clipPath, mask";
const NOT_MARKS = [
  DEFINITIONS,
  "text",
  ".openbot-chart-hover",
  ".openbot-chart-highlight",
  ".openbot-chart-grid-line",
  ".openbot-chart-baseline",
  ".openbot-chart-band",
  ".openbot-chart-radar-ring",
  ".openbot-chart-radar-spoke",
  ".openbot-chart-radial-grid",
  ".openbot-chart-ring-track",
  ".openbot-chart-gauge-track",
  ".openbot-chart-lollipop-halo",
  ".openbot-chart-funnel-band",
].join(",");
const PAINT = [
  "fill",
  "fill-opacity",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-dasharray",
  "opacity",
  "stop-color",
  "stop-opacity",
];

function finishAnimations(plot: HTMLElement): void {
  for (const animation of plot.getAnimations({ subtree: true })) {
    const end = animation.effect?.getComputedTiming().endTime;
    if (typeof end === "number" && Number.isFinite(end)) animation.finish();
  }
}

function frontShape(plot: HTMLElement): FrontShape {
  if (plot.closest(".openbot-chart-radar")) return "outward";
  return plot.closest(".openbot-chart-radial") ? "around" : "across";
}

async function drawSvg(
  context: CanvasRenderingContext2D,
  svg: SVGSVGElement,
  marks: ReadonlySet<Element>,
  origin: DOMRect,
): Promise<void> {
  const copy = svg.cloneNode(true);
  if (!(copy instanceof SVGSVGElement)) return;
  const copied = [...copy.querySelectorAll<SVGElement>("*")];
  for (const [index, element] of [...svg.querySelectorAll<SVGElement>("*")].entries()) {
    const target = copied[index];
    if (!target) continue;
    const style = getComputedStyle(element);
    target.removeAttribute("class");
    for (const name of PAINT) target.style.setProperty(name, style.getPropertyValue(name));
    if (element.matches(DRAWN) && !marks.has(element) && !element.closest(DEFINITIONS))
      target.style.setProperty("display", "none");
  }
  const box = svg.getBoundingClientRect();
  copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  copy.setAttribute("width", String(box.width));
  copy.setAttribute("height", String(box.height));
  copy.removeAttribute("style");
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(copy))}`;
  await image.decode();
  context.drawImage(image, box.left - origin.left, box.top - origin.top, box.width, box.height);
}

export async function readChartMarks(plot: HTMLElement): Promise<ChartMarks | null> {
  finishAnimations(plot);
  const elements = [...plot.querySelectorAll<SVGElement>(DRAWN)].filter((element) => !element.closest(NOT_MARKS));
  const origin = plot.getBoundingClientRect();
  if (elements.length === 0 || origin.width === 0) return null;

  const boxes = elements.map((element) => element.getBoundingClientRect());
  const centerY = origin.height / 2;
  const ratio = window.devicePixelRatio || 1;
  const picture = document.createElement("canvas");
  picture.width = Math.round(origin.width * ratio);
  picture.height = Math.round(origin.height * ratio);
  const context = picture.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.scale(ratio, ratio);
  const marks = new Set<Element>(elements);
  for (const svg of plot.querySelectorAll("svg")) await drawSvg(context, svg, marks, origin);

  return {
    width: origin.width,
    height: origin.height,
    shape: frontShape(plot),
    startAngle: plot.querySelector(".openbot-chart-gauge-fill") ? Math.PI / 2 : Math.PI,
    centerX: origin.width / 2,
    centerY,
    radius: Math.max(
      1,
      ...boxes.flatMap((box) => [
        Math.abs(box.top - origin.top - centerY),
        Math.abs(box.bottom - origin.top - centerY),
      ]),
    ),
    left: Math.min(...boxes.map((box) => box.left)) - origin.left,
    right: Math.max(...boxes.map((box) => box.right)) - origin.left,
    elements,
    picture,
  };
}
