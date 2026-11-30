import {
  childButtonCount,
  markBubbleHolds,
  watchBubbleHolds,
  watchChildButtons,
  watchChildHold,
} from "@openbot/ui/features/conversation/bubble-holds";
import { afterEach, describe, expect, it } from "vitest";

afterEach(() => document.body.replaceChildren());

function bubbleParts(html: string) {
  const shell = document.createElement("div");
  shell.className = "message-shell";
  const element = document.createElement("div");
  element.className = "ui-bubble";
  const content = document.createElement("div");
  content.className = "ui-bubble-content";
  content.innerHTML = html;
  element.append(content);
  shell.append(element);
  document.body.append(shell);
  return { shell, element, content };
}

const bubble = (html: string) => bubbleParts(html).element;

const holds = (element: Element) =>
  element
    .getAttributeNames()
    .filter((name) => name.startsWith("data-"))
    .sort();
const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("what a chat bubble holds, marked on the bubble instead of :has()", () => {
  it("marks a reply with text and a code block", () => {
    const element = bubble(
      '<div class="message-markdown"><p>Hi</p></div><section class="message-code-block"></section>',
    );
    markBubbleHolds(element);
    expect(holds(element)).toEqual(["data-holds-code", "data-holds-markdown"]);
  });

  it("marks a table or an image in the content blocks as a wide block", () => {
    const table = bubble('<div class="message-content-blocks"><div class="message-data-table-scroll"></div></div>');
    markBubbleHolds(table);
    expect(holds(table)).toEqual(["data-holds-block-table", "data-holds-data-table", "data-wide-block"]);
    const image = bubble('<div class="message-content-blocks"><p><img class="message-markdown-image"></p></div>');
    markBubbleHolds(image);
    expect(holds(image)).toEqual(["data-holds-block-image", "data-wide-block"]);
  });

  it("does not count a table outside the content blocks as a block table", () => {
    const element = bubble('<div class="message-markdown-table-scroll"></div>');
    markBubbleHolds(element);
    expect(holds(element)).toEqual(["data-holds-markdown-table"]);
  });

  it("marks image, video and gallery media", () => {
    const element = bubble(
      '<section class="image-generation"></section><ul class="image-gallery"></ul><div class="message-attachment" data-media="video" data-player="video"></div>',
    );
    markBubbleHolds(element);
    expect(holds(element)).toEqual([
      "data-holds-image-gallery",
      "data-holds-image-generation",
      "data-holds-video",
      "data-holds-video-player",
    ]);
  });

  it("follows the bubble's content before the next frame and mirrors it on the shell", async () => {
    const { shell, element, content } = bubbleParts("<p>streaming</p>");
    const stop = watchBubbleHolds(element, () => [element, shell]);
    await settled();
    expect(holds(element)).toEqual([]);
    const table = document.createElement("div");
    table.className = "message-data-table-scroll";
    content.append(table);
    await settled();
    expect(element.hasAttribute("data-holds-data-table")).toBe(true);
    expect(shell.hasAttribute("data-holds-data-table")).toBe(true);
    table.remove();
    await settled();
    expect(element.hasAttribute("data-holds-data-table")).toBe(false);
    stop();
  });

  it("marks a user message stack that shows media before its bubble", async () => {
    const stack = document.createElement("div");
    document.body.append(stack);
    const stop = watchChildHold(stack, "message-media-before", "data-holds-media-before");
    await settled();
    expect(stack.hasAttribute("data-holds-media-before")).toBe(false);
    const media = document.createElement("div");
    media.className = "message-media-before";
    stack.append(media);
    await settled();
    expect(stack.hasAttribute("data-holds-media-before")).toBe(true);
    stop();
  });
});

describe("the buttons of a file card", () => {
  it("counts the card's own buttons, up to six", () => {
    const card = document.createElement("div");
    card.innerHTML = "<button></button><span><button></button></span>".repeat(4) + "<button></button>".repeat(4);
    expect(childButtonCount(card)).toBe(6);
  });

  it("marks a file card with five buttons as wide, but not a media card", async () => {
    const card = document.createElement("div");
    card.innerHTML = "<button></button>".repeat(5);
    document.body.append(card);
    const stop = watchChildButtons(card);
    await settled();
    expect(card.getAttribute("data-buttons")).toBe("5");
    expect(card.hasAttribute("data-wide-file")).toBe(true);
    card.setAttribute("data-media", "audio");
    await settled();
    expect(card.hasAttribute("data-wide-file")).toBe(false);
    stop();
  });
});
