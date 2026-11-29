// Copy on a drawn Mermaid block (fork): the source stays the plain text, so editors, terminals and
// chats paste the code, and the HTML flavour shows the same source as a code block for rich text
// apps. The drawn diagram rides along in the HTML as an SVG data URL in `data-svg`, which design
// apps such as FigCraft import as editable layers; rich text apps ignore the attribute.
//
// The SVG is made self-contained first: Mermaid styles its drawing with a `<style>` sheet scoped
// to the diagram's id (attribute selectors, `!important`, CSS variables), which SVG importers read
// only in part. The browser resolves that sheet, and each element gets the result as its own
// style. A rectangle in the colour behind the preview goes under the drawing, so it looks as it
// does in the chat on any canvas.

const MAX_CLIPBOARD_SVG_LENGTH = 8_000_000;
const MAX_STYLED_ELEMENTS = 40_000;
const SVG_NS = "http://www.w3.org/2000/svg";

// SVG properties that pass to child elements: written where they differ from the parent's.
const INHERITED = [
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "letter-spacing",
  "text-anchor",
  "dominant-baseline",
  "visibility",
] as const;

// Properties that don't pass to child elements: written where they aren't the initial value.
const OWN: ReadonlyArray<readonly [string, string]> = [
  ["opacity", "1"],
  ["display", "inline"],
  ["alignment-baseline", "auto"],
  ["baseline-shift", "0px"],
];

export function mermaidClipboardHtml(source: string, svg: string | undefined): string {
  const code = `<code>${escapeHtml(source)}</code>`;
  if (!svg || svg.length > MAX_CLIPBOARD_SVG_LENGTH) return `<pre>${code}</pre>`;
  return `<pre data-svg="data:image/svg+xml;base64,${utf8Base64(svg)}">${code}</pre>`;
}

/**
 * `svg` with Mermaid's style sheet resolved into each element's own style and `background` (a CSS
 * colour) under the drawing. `svg` itself when the browser can't resolve it.
 */
export function selfContainedSvg(svg: string, background: string | undefined): string {
  if (typeof document === "undefined" || typeof DOMParser === "undefined") return svg;
  const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
  const source = parsed.documentElement;
  if (source.namespaceURI !== SVG_NS || source.localName !== "svg") return svg;
  if (source.getElementsByTagName("*").length > MAX_STYLED_ELEMENTS) return svg;
  // Resolved in an empty frame, as the chat's image of it is: none of this page's style sheets
  // (an app rule for `svg` or `*`) reach it.
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = "position:fixed;left:-100000px;top:0;width:10px;height:10px;border:0;visibility:hidden;";
  document.body.append(frame);
  try {
    const view = frame.contentWindow;
    const page = frame.contentDocument;
    if (!view || !page?.body) return svg;
    const root = page.importNode(source, true);
    page.body.append(root);
    inlineStyles(view, root, undefined);
    for (const style of [...root.querySelectorAll("style")]) style.remove();
    if (background) addBackground(root, background);
    return new XMLSerializer().serializeToString(root);
  } catch {
    return svg;
  } finally {
    frame.remove();
  }
}

// Each element's style becomes what the browser resolved for it (its own style attribute included).
function inlineStyles(view: Window, element: Element, parent: CSSStyleDeclaration | undefined): void {
  const computed = view.getComputedStyle(element);
  if (element.namespaceURI === SVG_NS && element.localName !== "style") {
    const values: string[] = [];
    for (const name of INHERITED) {
      const value = computed.getPropertyValue(name);
      if (value && (!parent || parent.getPropertyValue(name) !== value))
        values.push(`${name}:${svgValue(name, value)}`);
    }
    for (const [name, initial] of OWN) {
      const value = computed.getPropertyValue(name);
      if (value && value !== initial) values.push(`${name}:${svgValue(name, value)}`);
    }
    if (values.length > 0) element.setAttribute("style", values.join(";"));
    else element.removeAttribute("style");
  }
  for (const child of [...element.children]) inlineStyles(view, child, computed);
}

// Computed values in the forms SVG readers take: `url("#a")` as `url(#a)`, lengths without `px`.
function svgValue(name: string, value: string): string {
  if (name === "fill" || name === "stroke") {
    if (value.includes("url(")) return value.replace(/url\("([^"]*)"\)/gu, "url($1)");
    if (value === "none") return value;
    return svgColor(value) ?? value;
  }
  if (/^(stroke-width|stroke-dasharray|stroke-dashoffset|font-size|letter-spacing|baseline-shift)$/u.test(name)) {
    return value.replace(/(\d)px\b/gu, "$1");
  }
  return value;
}

type Rgba = [number, number, number, number];

// A computed colour as `rgb()`/`rgba()`, which every SVG reader takes. Browsers give colours of
// newer CSS (themes built with `color-mix()` or `oklch()`) as `color(srgb …)` and the like.
function svgColor(value: string): string | undefined {
  const rgba = parseColor(value) ?? parseColor(canvasColor(value));
  if (!rgba) return undefined;
  const [r, g, b, a] = rgba;
  return a >= 1 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${a})`;
}

function parseColor(value: string | undefined): Rgba | undefined {
  const text = value?.trim().toLowerCase() ?? "";
  const hex = /^#([0-9a-f]{3,8})$/u.exec(text)?.[1];
  if (hex && (hex.length === 3 || hex.length === 6)) {
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
    const channel = (i: number) => Number.parseInt(full.slice(i, i + 2), 16);
    return [channel(0), channel(2), channel(4), 1];
  }
  const numbers = (body: string) =>
    body
      .split(/[\s,/]+/u)
      .filter(Boolean)
      .map((part) => (part.endsWith("%") ? Number(part.slice(0, -1)) / 100 : Number(part)));
  const rgb = /^rgba?\(([^)]*)\)$/u.exec(text)?.[1];
  if (rgb) {
    const [r = NaN, g = NaN, b = NaN, a = 1] = numbers(rgb);
    return finite([Math.round(r), Math.round(g), Math.round(b), a]);
  }
  const srgb = /^color\(srgb\s+([^)]*)\)$/u.exec(text)?.[1];
  if (srgb) {
    const [r = NaN, g = NaN, b = NaN, a = 1] = numbers(srgb);
    return finite([Math.round(r * 255), Math.round(g * 255), Math.round(b * 255), a]);
  }
  return undefined;
}

function finite(rgba: Rgba): Rgba | undefined {
  return rgba.every(Number.isFinite) ? rgba : undefined;
}

let colorCanvas: CanvasRenderingContext2D | null | undefined;

// The browser's own conversion of a CSS colour to sRGB, for forms `parseColor` doesn't read.
function canvasColor(value: string): string | undefined {
  colorCanvas ??= typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  if (!colorCanvas) return undefined;
  // A value the canvas doesn't take leaves the one before: a colour no CSS names as itself.
  colorCanvas.fillStyle = "#010203";
  colorCanvas.fillStyle = value;
  const read = String(colorCanvas.fillStyle);
  return read === "#010203" ? undefined : read;
}

function addBackground(root: Element, background: string): void {
  const [x = NaN, y = NaN, width = NaN, height = NaN] =
    root
      .getAttribute("viewBox")
      ?.trim()
      .split(/[\s,]+/u)
      .map(Number) ?? [];
  if (![x, y, width, height].every(Number.isFinite) || !(width > 0 && height > 0)) return;
  const rect = root.ownerDocument.createElementNS(SVG_NS, "rect");
  rect.setAttribute("id", "Background");
  rect.setAttribute("x", String(x));
  rect.setAttribute("y", String(y));
  rect.setAttribute("width", String(width));
  rect.setAttribute("height", String(height));
  rect.setAttribute("style", `fill:${background};stroke:none`);
  root.insertBefore(rect, root.firstChild);
}

/** The colour behind `element`: the first opaque background up its ancestors, else `fallback`. */
export function backgroundBehind(element: Element | undefined, fallback: string): string {
  for (let at: Element | null | undefined = element; at; at = at.parentElement) {
    const colour = getComputedStyle(at).backgroundColor;
    const rgba = parseColor(colour) ?? parseColor(canvasColor(colour));
    if (rgba && rgba[3] > 0) return `rgb(${rgba[0]}, ${rgba[1]}, ${rgba[2]})`;
  }
  return fallback;
}

function escapeHtml(text: string): string {
  return text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;");
}

function utf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  }
  return btoa(binary);
}
