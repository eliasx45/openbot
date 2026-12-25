export const canCopyImages = () =>
  typeof ClipboardItem !== "undefined" && typeof navigator.clipboard?.write === "function";

export function drawPng(source: CanvasImageSource, width: number, height: number): Promise<Blob> {
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d")?.drawImage(source, 0, 0);
  return canvas.convertToBlob({ type: "image/png" });
}

export async function pngFile(file: Blob): Promise<Blob> {
  if (file.type === "image/png") return file;
  const bitmap = await createImageBitmap(file);
  try {
    return await drawPng(bitmap, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}
