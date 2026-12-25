import { ArchiveRestore, ContextMenu, PanelRight, PencilLine } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { Show } from "solid-js";
import { CopyChatLinkItems } from "../../chat-links/CopyChatLinkItems";
import { TabCloseMenu } from "./TabCloseMenu";
import { ThreadArchiveItems } from "./ThreadArchiveItems";
import { MAIN_THREAD_ID, type ThreadHeaderProps } from "./thread-types";

export function ThreadTabMenuItems(props: {
  header: ThreadHeaderProps;
  threadId: string;
  onRename?: (() => void) | undefined;
}) {
  const { t } = useText();
  const tabs = () => props.header.tabs;
  const tab = () => tabs().find((thread) => thread.id === props.threadId);
  const target = () => tab() ?? props.header.threads.find((thread) => thread.id === props.threadId);
  const hasTab = () => tab() !== undefined || props.threadId === MAIN_THREAD_ID;
  const index = () => tabs().findIndex((thread) => thread.id === props.threadId);
  const isSide = () => target()?.kind === "side";
  const canMoveToSide = () => tab() !== undefined && isSide() && props.header.onMoveToSide !== undefined;
  const canRemove = () => isSide() && (props.header.onArchive !== undefined || props.header.onDelete !== undefined);
  const canRestore = () => target()?.kind === "archived" && props.header.onArchive !== undefined;
  const linkTarget = () => {
    const links = props.header.chatLinks;
    const agentId = props.header.agentId;
    if (!links || agentId === undefined || target()?.kind === "draft") return undefined;
    return { links, agentId, threadId: props.threadId === MAIN_THREAD_ID ? null : props.threadId };
  };
  const hasOtherActions = () =>
    props.onRename !== undefined || canMoveToSide() || linkTarget() !== undefined || canRemove() || canRestore();
  return (
    <>
      <Show when={props.onRename}>
        {(rename) => (
          <>
            <ContextMenu.Item onSelectAfterClose={() => rename()()}>
              <PencilLine class="agent-context-icon size-4" aria-hidden="true" />
              <span>{t("common.rename")}</span>
            </ContextMenu.Item>
            <ContextMenu.Separator />
          </>
        )}
      </Show>
      <Show when={canMoveToSide()}>
        <ContextMenu.Item onSelect={() => props.header.onMoveToSide?.(props.threadId)}>
          <PanelRight class="agent-context-icon size-4" aria-hidden="true" />
          <span>{t("conversation.threads.toSide")}</span>
        </ContextMenu.Item>
        <ContextMenu.Separator />
      </Show>
      <Show when={linkTarget()}>
        {(link) => (
          <>
            <CopyChatLinkItems
              links={link().links}
              onCopy={(form) => link().links.copy(link().agentId, link().threadId, form)}
            />
            <Show when={hasTab()}>
              <ContextMenu.Separator />
            </Show>
          </>
        )}
      </Show>
      <Show when={hasTab()}>
        <TabCloseMenu
          nested={hasOtherActions()}
          onClose={() => props.header.onClose(props.threadId)}
          onCloseOthers={() => props.header.onCloseOthers(props.threadId)}
          onCloseLeft={() => props.header.onCloseToTheLeft(props.threadId)}
          onCloseRight={() => props.header.onCloseToTheRight(props.threadId)}
          hasOthers={tabs().some((thread) => thread.id !== props.threadId)}
          hasLeft={index() > 0}
          hasRight={index() < tabs().length - 1}
        />
      </Show>
      <Show when={canRestore()}>
        <ContextMenu.Separator />
        <ContextMenu.Item onSelect={() => props.header.onRestore(props.threadId)}>
          <ArchiveRestore class="agent-context-icon size-4" aria-hidden="true" />
          <span>{t("conversation.threads.restore")}</span>
        </ContextMenu.Item>
      </Show>
      <Show when={canRemove()}>
        <Show when={hasTab() || linkTarget() !== undefined}>
          <ContextMenu.Separator />
        </Show>
        <Show when={target()}>
          {(thread) => (
            <ThreadArchiveItems thread={thread()} onArchive={props.header.onArchive} onDelete={props.header.onDelete} />
          )}
        </Show>
      </Show>
    </>
  );
}
