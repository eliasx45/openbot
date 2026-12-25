import { createContext, createEffect, createSignal, onCleanup, onSettled, useContext } from "solid-js";
import { createScrollFades } from "../../components/createScrollFades";
import { prefersReducedMotion } from "../../utils";
import { createSidebarDragEngine } from "./createSidebarDragEngine";
import { SIDEBAR_DRAG_SELECTORS } from "./sidebar-drag-dom";
import { SIDEBAR_NO_LIST_FILTER } from "./sidebar-list-filter";
import { type SidebarPinnedItem, sidebarPinnedItemKey } from "./sidebar-pins";
import { createSidebarRowMotion } from "./sidebar-row-motion";
import { type SidebarProps, sidebarChatOrderSortsSections } from "./sidebar-types";
import { createSidebarAnnouncementStore } from "./stores/announcement-store";
import { createSidebarDataStore } from "./stores/data-store";
import { createSidebarDragStateStore } from "./stores/drag-state-store";
import { createSidebarFileDropTargets } from "./stores/file-drop-store";
import { createSidebarLayoutActions } from "./stores/layout-actions";
import { createSidebarPendingStore } from "./stores/pending-store";
import { createSidebarTabStore } from "./stores/tab-store";

/**
 * Fork (docs/fork/FEATURES.md, "Sidebar updates cost near zero while bots stream"): set on the agent list
 * while it scrolls and for a moment after. Rows passing under a still pointer then start no hover work:
 * no hover face (each one remounted its avatar twice), no chat prefetch.
 */
export const SIDEBAR_SCROLLING_ATTRIBUTE = "data-sidebar-scrolling";
const SIDEBAR_SCROLL_REST_MS = 150;

export function createSidebarScope(props: SidebarProps) {
  const layoutMutable = () => props.layoutMutable !== false;
  const scrollFades = createScrollFades({ stuck: ".sidebar-folder > header" });

  const { announce, announceError, reorderAnnouncement } = createSidebarAnnouncementStore();
  let dragActive = () => false;
  const [pointerInList, setPointerInList] = createSignal(false);
  const [threadsOpenIds, setThreadsOpenIds] = createSignal<ReadonlySet<string>>(new Set());
  const agentThreadsOpen = (agentId: string) => threadsOpenIds().has(agentId);
  const toggleAgentThreads = (agentId: string) =>
    setThreadsOpenIds((current) => {
      const next = new Set(current);
      if (!next.delete(agentId)) next.add(agentId);
      return next;
    });
  const {
    assignedSectionId,
    chatIsFolderPinned,
    chatIsUnread,
    chatKind,
    chatName,
    chatPinnedItems,
    customSectionById,
    directThreadByMember,
    filterFolders,
    filteredAgents,
    filteredChats,
    filteredChatsBySection,
    listFilter,
    listFilterCount,
    listFiltered,
    orderedPeople,
    personById,
    resolvedPinnedItems,
    sectionAcceptsChat,
    sectionCanNest,
    sectionChatCount,
    sectionChildren,
    sectionIsCollapsed,
    sectionIsInside,
    sectionItems,
    sectionLabel,
    sectionParent,
    sectionPosition,
    sectionUnreadAgentIds,
    sectionUnreadCount,
    setListFilter,
    shownPeople,
    toggleSection,
    unreadChats,
    userHiddenAgentList,
    userHiddenSince,
    visiblePinnedKeys,
    visibleSectionIds,
    waitingChats,
  } = createSidebarDataStore({ props, dragActive: () => dragActive(), pointerInList });
  const sidebarTabs = createSidebarTabStore({
    props,
    filterFolders,
    listFilter,
    listFilterCount,
    setListFilter,
  });
  const layoutDraggable = () => layoutMutable() && !listFiltered();
  const chatsDraggable = () => layoutDraggable() && !sidebarChatOrderSortsSections(props.chatOrder);
  const {
    cancelSectionEditor,
    closeDelete,
    confirmDelete,
    confirmSectionDelete,
    deleteError,
    deleteTarget,
    channelDeleteTarget,
    deleting,
    leaveSectionEditor,
    openDelete,
    pending,
    releaseSectionNameInput,
    saveSectionEditor,
    sectionDeleteTarget,
    setSectionNameInput,
    startCreateSection: startCreateSectionEditor,
    startRenameSection,
    updateSectionEditorName,
  } = createSidebarPendingStore({ customSectionById, props });
  const startCreateSection = (agentId?: string, parentId?: string) => {
    setListFilter(SIDEBAR_NO_LIST_FILTER);
    startCreateSectionEditor(agentId, parentId);
  };
  let agentList: HTMLElement | undefined;
  let scrollRest: number | undefined;
  const endListScroll = () => {
    scrollRest = undefined;
    agentList?.removeAttribute(SIDEBAR_SCROLLING_ATTRIBUTE);
  };
  const noteListScroll = () => {
    scrollFades.measure();
    if (scrollRest === undefined) agentList?.setAttribute(SIDEBAR_SCROLLING_ATTRIBUTE, "");
    else window.clearTimeout(scrollRest);
    scrollRest = window.setTimeout(endListScroll, SIDEBAR_SCROLL_REST_MS);
  };
  const rowMotion = createSidebarRowMotion();
  const foldersSupported = () => props.foldersSupported === true && layoutMutable();
  const dragFolders = () =>
    foldersSupported() ? { canNest: sectionCanNest, isInside: sectionIsInside, parent: sectionParent } : null;

  const dragState = createSidebarDragStateStore({
    assignedSectionId,
    chatKind,
    sectionAcceptsChat,
    sectionParent,
    sectionReorderSlides: (sectionId, targetSectionId) =>
      !foldersSupported() || sectionParent(sectionId) === sectionParent(targetSectionId),
  });
  dragActive = () => dragState.draggingKind() !== undefined;
  const {
    assignChatSection,
    commitSidebarDrop,
    duplicateSection,
    moveFolderTo,
    movePersonByKeyboard,
    movePinnedItem,
    moveSection,
    sectionSiblingIndex,
  } = createSidebarLayoutActions({
    announce,
    announceError,
    assignedSectionId,
    canPinDraggedSidebarItem: dragState.canPinDraggedSidebarItem,
    chatName,
    chatPinnedItems,
    draggedSidebarItem: dragState.draggedSidebarItem,
    filteredChatsBySection,
    foldersSupported,
    layoutMutable,
    orderedPeople,
    personById,
    props,
    sectionCanNest,
    sectionChildren,
    sectionItems,
    sectionLabel,
    sectionParent,
    visiblePinnedKeys,
    visibleSectionIds,
  });
  const {
    dropSidebarNativeDrag,
    endChatDragging,
    handleListDragLeave,
    sidebarClickIsSuppressed,
    startChatDragging,
    startNativeItemDragging,
    startPersonDragging,
    startSectionDragging,
    stopSidebarDragging,
    suppressSidebarClicks,
    updateSidebarNativeDrag,
  } = createSidebarDragEngine({
    assignedSectionId,
    canPinDraggedItem: dragState.canPinDraggedSidebarItem,
    chatKind,
    chatPinnedItems,
    commitSidebarDrop,
    dragState,
    getAgentList: () => agentList,
    rowMotion,
    orderedPeople,
    props,
    scrollFades,
    sectionAcceptsChat,
    folders: dragFolders,
    sectionChildren,
    sectionIsCollapsed,
    sectionItems,
    visiblePinnedKeys,
    visibleSectionIds,
  });

  const { createFileDropTarget } = createSidebarFileDropTargets({ props, dragActive: () => dragActive() });

  const trackListPointer = (event: PointerEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target === null) {
      setPointerInList(false);
      return;
    }
    if (agentList?.contains(target) === true) setPointerInList(true);
    else if (target.closest("[data-popper-positioner], .agent-context-menu") === null) setPointerInList(false);
  };
  const releaseListPointer = (event: PointerEvent) => {
    if (event.pointerType !== "touch" && event.relatedTarget === null) setPointerInList(false);
  };
  const releaseOnBlur = () => setPointerInList(false);
  document.addEventListener("pointerover", trackListPointer);
  document.addEventListener("pointerout", releaseListPointer);
  window.addEventListener("blur", releaseOnBlur);

  onCleanup(() => {
    document.removeEventListener("pointerover", trackListPointer);
    document.removeEventListener("pointerout", releaseListPointer);
    window.removeEventListener("blur", releaseOnBlur);
    stopSidebarDragging();
    rowMotion.detach();
    scrollFades.stop();
    if (scrollRest !== undefined) window.clearTimeout(scrollRest);
  });

  createEffect(
    () => [
      resolvedPinnedItems(),
      waitingChats(),
      unreadChats(),
      filteredChats(),
      orderedPeople(),
      userHiddenAgentList(),
    ],
    () => {
      scrollFades.remeasure();
    },
  );

  const setAgentListElement = (element: HTMLElement) => {
    agentList = element;
    scrollFades.bind(element);
    rowMotion.attach(element);
  };

  function setMenuPin(item: SidebarPinnedItem, pinned: boolean, placement: "top" | "folder" = "top") {
    const pin = placement === "folder" ? props.onFolderPin : props.onPin;
    const unpin = placement === "folder" ? props.onFolderUnpin : props.onUnpin;
    const change = pinned ? pin : unpin;
    if (!change) return;
    change(item);
    const selector =
      placement === "top" && pinned
        ? `[data-pinned-key="${CSS.escape(sidebarPinnedItemKey(item))}"]`
        : `[data-chat-id="${CSS.escape(item.id)}"]`;
    onSettled(() => {
      let target = agentList?.querySelector<HTMLElement>(`${selector} .agent-row`);
      if (!target?.isConnected) return;
      let collapsed = target.closest(SIDEBAR_DRAG_SELECTORS.closedBody);
      while (collapsed) {
        target = collapsed.parentElement?.querySelector<HTMLElement>(":scope > header .sidebar-section-toggle");
        if (!target) return;
        collapsed = target.closest(SIDEBAR_DRAG_SELECTORS.closedBody);
      }
      target.scrollIntoView({ block: "nearest", behavior: "instant" });
      if (prefersReducedMotion()) return;
      target.animate([{ backgroundColor: "var(--openbot-accent-soft)" }, {}], { duration: 300, easing: "ease-out" });
      target.querySelector(".agent-row-avatar")?.animate(
        [
          { translate: pinned ? "0 8px" : "0 -8px", scale: "0.92" },
          { translate: "0 0", scale: "1" },
        ],
        { duration: 200, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
      );
    });
  }

  return {
    agentThreadsOpen,
    assignChatSection,
    cancelSectionEditor,
    closeDelete,
    confirmDelete,
    confirmSectionDelete,
    createFileDropTarget,
    customSectionById,
    deleteError,
    deleteTarget,
    channelDeleteTarget,
    deleting,
    chatIsFolderPinned,
    chatIsUnread,
    chatPinnedItems,
    chatsDraggable,
    directThreadByMember,
    dragOffset: dragState.dragOffset,
    dragOverPinnedKey: dragState.dragOverPinnedKey,
    draggedChatId: dragState.draggedChatId,
    draggedPinnedKey: dragState.draggedPinnedKey,
    draggingKind: dragState.draggingKind,
    dropSidebarNativeDrag,
    duplicateSection,
    emptyPinnedDropVisible: dragState.emptyPinnedDropVisible,
    endChatDragging,
    filterFolders,
    filteredAgents,
    filteredChats,
    filteredChatsBySection,
    foldersSupported,
    handleListDragLeave,
    layoutDraggable,
    layoutMutable,
    leaveSectionEditor,
    listFilter,
    listFilterCount,
    listFiltered,
    movePersonByKeyboard,
    movePinnedItem,
    moveFolderTo,
    moveSection,
    noteListScroll,
    openDelete,
    orderedPeople,
    pending,
    pinnedDropActive: dragState.pinnedDropActive,
    props,
    releaseSectionNameInput,
    reorderAnnouncement,
    resolvedPinnedItems,
    saveSectionEditor,
    scrollFades,
    sectionDeleteTarget,
    sectionCanNest,
    sectionChatCount,
    sectionChildren,
    sectionDragClasses: dragState.sectionDragClasses,
    sectionIsCollapsed,
    sectionItems,
    sectionLabel,
    sectionParent,
    sectionPosition,
    sectionSiblingIndex,
    sectionUnreadAgentIds,
    sectionUnreadCount,
    setAgentListElement,
    setListFilter,
    setMenuPin,
    setSectionNameInput,
    shownPeople,
    sidebarClickIsSuppressed,
    sidebarTabs,
    startChatDragging,
    startCreateSection,
    startNativeItemDragging,
    startPersonDragging,
    startRenameSection,
    startSectionDragging,
    stopSidebarDragging,
    suppressSidebarClicks,
    toggleAgentThreads,
    toggleSection,
    unreadChats,
    updateSectionEditorName,
    updateSidebarNativeDrag,
    userHiddenAgentList,
    userHiddenSince,
    visibleSectionIds,
    waitingChats,
  };
}

export type SidebarScope = ReturnType<typeof createSidebarScope>;

export const SidebarScopeContext = createContext<SidebarScope>();

export function useSidebarScope(): SidebarScope {
  const scope = useContext(SidebarScopeContext);
  if (!scope) throw new Error("Sidebar scope is unavailable outside Sidebar.");
  return scope;
}
