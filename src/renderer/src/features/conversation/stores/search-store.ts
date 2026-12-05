import type { AgentMessage } from "@openbot/ui/data";
import { prefersReducedMotion } from "@openbot/ui/utils";
import { createEffect, flush, onCleanup } from "solid-js";
import { matchesShortcut } from "../../../keyboard-shortcut-preference";
import type { ChatSearchMatch } from "../chat-search";
import { clearChatSearchHighlights, findChatSearchMatches, renderChatSearchHighlights } from "../chat-search";
import type { ConversationProps } from "../conversation-types";

export interface SearchStoreDeps {
  props: Pick<ConversationProps, "onSearchMessages" | "onOpenSearchMessage"> & {
    messages: readonly Pick<AgentMessage, "id" | "body" | "items">[];
  };
  chatSearchOpen: () => boolean;
  chatSearchQuery: () => string;
  activeChatSearchIndex: () => number;
  scrollElement: () => HTMLElement | undefined;
  revealMatch: () => void;
  drawMessage: (messageId: string) => boolean;
  setChatSearchOpen: (open: boolean) => void;
  setChatSearchQuery: (query: string) => void;
  chatSearchMatches: () => ChatSearchMatch[];
  setChatSearchMatches: (matches: ChatSearchMatch[]) => void;
  chatSearchMessageIds: () => string[];
  setChatSearchMessageIds: (ids: string[]) => void;
  setChatSearchTotal: (total: number) => void;
  setActiveChatSearchIndex: (update: number | ((current: number) => number)) => void;
}

const DRAW_MATCH_FRAMES = 12;
const HOLD_MATCH_MS = 1_000;
const HOLD_MATCH_SLACK_PX = 48;

export function createSearchStore(deps: SearchStoreDeps) {
  let chatSearchInput: HTMLInputElement | undefined;
  let chatSearchReturnFocus: HTMLElement | undefined;
  let pendingReturnFocus: { frame: number; element: HTMLElement } | undefined;

  let chatSearchFrame: number | undefined;
  let chatSearchTimer: ReturnType<typeof setTimeout> | undefined;
  let chatSearchRequest = 0;
  let lastChatSearchQuery = "";
  let stopHoldingMatch: (() => void) | undefined;
  let revealedMessageId: string | undefined;

  const matchMessageId = (match: ChatSearchMatch | undefined) => match?.message.dataset.chatSearchMessage;

  function openSearchResult(messageId: string): void {
    const drawn = deps
      .scrollElement()
      ?.querySelector<HTMLElement>(`[data-chat-search-message="${CSS.escape(messageId)}"]`);
    if (drawn) revealSearchMessage(drawn);
    else void deps.props.onOpenSearchMessage?.(messageId);
  }

  // Fork: a far match (or a jump to a server result) is centred on its text at once and held there for a
  // moment while the rows around it settle; a near one glides into view (upstream's scroll).
  function revealSearchMessage(message: HTMLElement, match?: ChatSearchMatch): void {
    revealedMessageId = message.dataset.chatSearchMessage;
    deps.revealMatch();
    stopHoldingMatch?.();
    stopHoldingMatch = undefined;
    const scroller = deps.scrollElement();
    const far = deps.props.onSearchMessages !== undefined || matchIsFar(message, scroller);
    if (match && far && scroller) {
      centerMatch(match, scroller);
      stopHoldingMatch = holdMatchInView(match, scroller);
    } else
      message.scrollIntoView({
        behavior: prefersReducedMotion() ? "auto" : "smooth",
        block: "center",
        inline: "nearest",
      });
  }

  createEffect(
    () => {
      const open = deps.chatSearchOpen();
      const query = deps.chatSearchQuery();
      return {
        open,
        query,
        messageSignature:
          open && query.trim()
            ? deps.props.messages
                .map((message) => `${message.id}:${message.body}:${message.items?.join("\u0000") ?? ""}`)
                .join("\u0001")
            : "",
        remoteMessageIds: deps.chatSearchMessageIds(),
        activeRemoteIndex: deps.activeChatSearchIndex(),
      };
    },
    ({ open, query, remoteMessageIds, activeRemoteIndex }) => {
      if (chatSearchFrame !== undefined) cancelAnimationFrame(chatSearchFrame);
      if (chatSearchTimer !== undefined) clearTimeout(chatSearchTimer);
      const queryChanged = query !== lastChatSearchQuery;
      lastChatSearchQuery = query;
      if (!open || !query.trim()) {
        chatSearchRequest += 1;
        revealedMessageId = undefined;
        deps.setChatSearchMatches([]);
        if (remoteMessageIds.length > 0) deps.setChatSearchMessageIds([]);
        deps.setChatSearchTotal(0);
        deps.setActiveChatSearchIndex(-1);
        clearChatSearchHighlights();
        return;
      }
      if (deps.props.onSearchMessages) {
        if (queryChanged) {
          const request = ++chatSearchRequest;
          chatSearchTimer = setTimeout(() => {
            void deps.props
              .onSearchMessages?.(query)
              .then((result) => {
                if (request !== chatSearchRequest) return;
                const previousMessageId = deps.chatSearchMessageIds()[deps.activeChatSearchIndex()];
                const keptIndex = previousMessageId ? result.messageIds.indexOf(previousMessageId) : -1;
                const index = keptIndex >= 0 ? keptIndex : result.messageIds.length > 0 ? 0 : -1;
                deps.setChatSearchMessageIds(result.messageIds);
                deps.setChatSearchTotal(result.total);
                deps.setActiveChatSearchIndex(index);
                const messageId = result.messageIds[index];
                if (messageId && messageId !== previousMessageId) {
                  revealedMessageId = undefined;
                  openSearchResult(messageId);
                }
              })
              .catch(() => {
                if (request !== chatSearchRequest) return;
                deps.setChatSearchMessageIds([]);
                deps.setChatSearchTotal(0);
                deps.setActiveChatSearchIndex(-1);
              });
          }, 150);
        }
        const activeMessageId = remoteMessageIds[activeRemoteIndex];
        const findActive = (frame: number) => {
          chatSearchFrame = requestAnimationFrame(() => {
            chatSearchFrame = undefined;
            const scrollElement = deps.scrollElement();
            if (!scrollElement || !activeMessageId) return;
            const matches = findChatSearchMatches(scrollElement, query).filter(
              (match) => match.message.dataset.chatSearchMessage === activeMessageId,
            );
            if (matches.length === 0 && frame < DRAW_MATCH_FRAMES && deps.drawMessage(activeMessageId)) {
              findActive(frame + 1);
              return;
            }
            deps.setChatSearchMatches(matches);
          });
        };
        findActive(0);
        return;
      }
      chatSearchFrame = requestAnimationFrame(() => {
        chatSearchFrame = undefined;
        const scrollElement = deps.scrollElement();
        if (!scrollElement) return;
        const previousMatches = deps.chatSearchMatches();
        const matches = findChatSearchMatches(scrollElement, query);
        deps.setChatSearchMatches(matches);
        deps.setActiveChatSearchIndex((current) => {
          if (matches.length === 0) return -1;
          if (queryChanged || current < 0) {
            const previousMessageId = matchMessageId(previousMatches[current]);
            const keptIndex = previousMessageId
              ? matches.findIndex((match) => matchMessageId(match) === previousMessageId)
              : -1;
            return Math.max(keptIndex, 0);
          }
          return Math.min(current, matches.length - 1);
        });
      });
    },
  );

  createEffect(
    () => ({
      open: deps.chatSearchOpen(),
      matches: deps.chatSearchMatches(),
      activeIndex: deps.activeChatSearchIndex(),
    }),
    ({ open, matches, activeIndex }) => {
      if (!open) return;
      const renderedIndex = deps.props.onSearchMessages ? 0 : activeIndex;
      renderChatSearchHighlights(matches, renderedIndex);
      const match = matches[renderedIndex];
      if (!match || matchMessageId(match) === revealedMessageId) return;
      revealSearchMessage(match.message, match);
    },
  );

  onCleanup(() => {
    stopHoldingMatch?.();
    chatSearchRequest += 1;
    if (chatSearchFrame !== undefined) cancelAnimationFrame(chatSearchFrame);
    if (chatSearchTimer !== undefined) clearTimeout(chatSearchTimer);
    clearChatSearchHighlights();
  });

  function openChatSearch(): void {
    if (pendingReturnFocus) {
      cancelAnimationFrame(pendingReturnFocus.frame);
      chatSearchReturnFocus = pendingReturnFocus.element;
      pendingReturnFocus = undefined;
    } else if (!deps.chatSearchOpen() && document.activeElement instanceof HTMLElement) {
      chatSearchReturnFocus = document.activeElement;
    }
    deps.setChatSearchOpen(true);
    flush();
    if (chatSearchInput?.isConnected) focusChatSearchInput();
    else requestAnimationFrame(focusChatSearchInput);
  }

  function focusChatSearchInput(): void {
    chatSearchInput?.focus();
    chatSearchInput?.select();
  }

  function closeChatSearch(restoreFocus = true): void {
    chatSearchRequest += 1;
    deps.setChatSearchOpen(false);
    deps.setChatSearchQuery("");
    deps.setChatSearchMatches([]);
    deps.setChatSearchMessageIds([]);
    deps.setChatSearchTotal(0);
    deps.setActiveChatSearchIndex(-1);
    clearChatSearchHighlights();
    const returnFocus = chatSearchReturnFocus;
    if (restoreFocus && returnFocus?.isConnected) {
      const frame = requestAnimationFrame(() => {
        pendingReturnFocus = undefined;
        returnFocus.focus();
      });
      pendingReturnFocus = { frame, element: returnFocus };
    }
    chatSearchReturnFocus = undefined;
  }

  function moveChatSearch(direction: 1 | -1): void {
    const remoteIds = deps.chatSearchMessageIds();
    const total = deps.props.onSearchMessages ? remoteIds.length : deps.chatSearchMatches().length;
    if (total === 0) return;
    revealedMessageId = undefined;
    const matches = deps.chatSearchMatches();
    deps.setActiveChatSearchIndex((current) => {
      const next = (current + direction + total) % total;
      if (deps.props.onSearchMessages) {
        const messageId = remoteIds[next];
        if (messageId) openSearchResult(messageId);
      }
      const unchangedLocalMatch = next === current && !deps.props.onSearchMessages ? matches[next] : undefined;
      if (unchangedLocalMatch) revealSearchMessage(unchangedLocalMatch.message, unchangedLocalMatch);
      return next;
    });
  }

  function handleChatSearchShortcut(event: KeyboardEvent): void {
    if (event.defaultPrevented) return;
    const primaryModifier = event.metaKey || event.ctrlKey;
    const key = event.key.toLocaleLowerCase();
    if (matchesShortcut(event, "searchChat")) {
      event.preventDefault();
      event.stopPropagation();
      openChatSearch();
      return;
    }
    if (!deps.chatSearchOpen() || !primaryModifier || event.altKey || key !== "g") return;
    event.preventDefault();
    event.stopPropagation();
    moveChatSearch(event.shiftKey ? -1 : 1);
  }

  const setChatSearchInputElement = (element: HTMLInputElement) => {
    chatSearchInput = element;
  };

  return {
    openChatSearch,
    closeChatSearch,
    moveChatSearch,
    handleChatSearchShortcut,
    setChatSearchInputElement,
  };
}

function matchIsFar(message: HTMLElement, scroller: HTMLElement | undefined): boolean {
  if (!scroller) return false;
  const view = scroller.getBoundingClientRect();
  const row = message.getBoundingClientRect();
  return row.bottom <= view.top || row.top >= view.bottom;
}

function matchOffCenter(match: ChatSearchMatch, scroller: HTMLElement): number | undefined {
  const box = match.range.getBoundingClientRect();
  if (box.width === 0 && box.height === 0) return undefined;
  const view = scroller.getBoundingClientRect();
  return box.top + box.height / 2 - (view.top + view.height / 2);
}

function centerMatch(match: ChatSearchMatch, scroller: HTMLElement): void {
  const offset = matchOffCenter(match, scroller);
  if (offset === undefined) match.message.scrollIntoView({ behavior: "auto", block: "center", inline: "nearest" });
  else scroller.scrollTop += offset;
}

function holdMatchInView(match: ChatSearchMatch, scroller: HTMLElement): () => void {
  const until = performance.now() + HOLD_MATCH_MS;
  let frame: number | undefined;
  const stop = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    for (const type of READER_INPUT) scroller.removeEventListener(type, stop);
  };
  for (const type of READER_INPUT) scroller.addEventListener(type, stop, { passive: true });
  const step = () => {
    frame = undefined;
    if (!match.message.isConnected || performance.now() > until) {
      stop();
      return;
    }
    if (Math.abs(matchOffCenter(match, scroller) ?? 0) > HOLD_MATCH_SLACK_PX) centerMatch(match, scroller);
    frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
  return stop;
}

const READER_INPUT = ["wheel", "pointerdown", "keydown", "touchstart"] as const;
