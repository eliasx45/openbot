import type { AttachmentSummary } from "@openbot/contracts/ipc";
import { ContextMenu, toast } from "@openbot/ui";
import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import { useText } from "../../text";
import { canCopyImages, pngFile } from "./image-clipboard";

export type LoadOriginalImage = (image: AttachmentSummary) => Promise<Blob>;

export function PictureMenu(props: {
  image: AttachmentSummary | undefined;
  loadOriginal?: LoadOriginalImage | undefined;
  onDownload?: ((image: AttachmentSummary) => void) | undefined;
  children: JSX.Element;
}) {
  const { t } = useText();
  const hasMenu = () =>
    props.loadOriginal !== undefined && props.image !== undefined && props.image.mimeType !== "image/svg+xml";
  const copy = () => {
    if (!props.image || !props.loadOriginal) return;
    const png = props.loadOriginal(props.image).then(pngFile);
    navigator.clipboard.write([new ClipboardItem({ "image/png": png })]).then(
      () => toast.success(t("chat.image.copied")),
      () => toast.error(t("chat.image.copyFailed")),
    );
  };
  const download = () => {
    if (props.image) props.onDownload?.(props.image);
  };
  return (
    <Show when={hasMenu()} fallback={props.children}>
      <ContextMenu.Root modal={false}>
        <ContextMenu.Trigger
          as="div"
          class="picture-menu-trigger"
          data-picture-menu=""
          onPointerDown={(event: PointerEvent) => {
            if (event.pointerType !== "mouse") event.stopPropagation();
          }}
        >
          {props.children}
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content>
            <Show when={canCopyImages()}>
              <ContextMenu.Item onSelect={copy}>{t("chat.image.copy")}</ContextMenu.Item>
            </Show>
            <Show when={props.onDownload}>
              <ContextMenu.Item onSelect={download}>{t("common.download")}</ContextMenu.Item>
            </Show>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    </Show>
  );
}
