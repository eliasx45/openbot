import { rememberedMediaSize } from "@openbot/ui/features/conversation/media-size-memory";
import {
  keepRecentChatImage,
  keptRecentChatImages,
  warmChatPictures,
} from "@openbot/ui/features/conversation/recent-chat-images";
import { describe, expect, it } from "vitest";

// Fork (docs/fork/FEATURES.md, "Chat switch shows the chat in the next frame"): a chat opened again draws its
// pictures complete in the click's task, because the pictures it showed lately stay loaded (bounded).
function loadedPicture(source: string, width = 768, height = 480): HTMLImageElement {
  const image = document.createElement("img");
  image.src = source;
  Object.defineProperty(image, "complete", { value: true });
  Object.defineProperty(image, "naturalWidth", { value: width });
  Object.defineProperty(image, "naturalHeight", { value: height });
  return image;
}

describe("the pictures a chat showed lately", () => {
  it("stay loaded once each, at most 96, never full-size originals or inline data", () => {
    const before = keptRecentChatImages();
    keepRecentChatImage(loadedPicture("openbot-attachment://file/a?preview=1"));
    keepRecentChatImage(loadedPicture("openbot-attachment://file/a?preview=1"));
    expect(keptRecentChatImages()).toBe(before + 1);

    keepRecentChatImage(loadedPicture("openbot-attachment://file/original", 2400, 1500));
    keepRecentChatImage(loadedPicture("data:image/png;base64,AAAA"));
    expect(keptRecentChatImages()).toBe(before + 1);

    for (let index = 0; index < 120; index += 1) {
      keepRecentChatImage(loadedPicture(`openbot-attachment://file/many-${index}?preview=1`));
    }
    expect(keptRecentChatImages()).toBe(96);
  });

  it("load ahead for a chat about to open and remember their size for the picture's box", () => {
    const pictures: HTMLImageElement[] = [];
    const RealImage = globalThis.Image;
    globalThis.Image = class extends RealImage {
      constructor() {
        super();
        pictures.push(this);
      }
    };
    try {
      warmChatPictures([
        {
          id: "file-1",
          name: "a.png",
          size: 1,
          kind: "file",
          mimeType: "text/plain",
          previewKind: "none",
          previewUrl: null,
        },
        {
          id: "picture-1",
          name: "b.png",
          size: 1,
          kind: "image",
          mimeType: "image/png",
          previewKind: "image",
          previewUrl: "openbot-attachment://file/picture-1?preview=1",
        },
      ]);
    } finally {
      globalThis.Image = RealImage;
    }
    expect(pictures).toHaveLength(1);
    const picture = pictures[0];
    if (!picture) throw new Error("No picture loaded ahead.");
    Object.defineProperty(picture, "complete", { value: true });
    Object.defineProperty(picture, "naturalWidth", { value: 768 });
    Object.defineProperty(picture, "naturalHeight", { value: 512 });
    picture.dispatchEvent(new Event("load"));
    expect(rememberedMediaSize("picture-1")).toEqual({ width: 768, height: 512 });
  });
});
