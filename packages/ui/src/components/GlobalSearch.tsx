import {
  ArrowDown,
  ArrowRightToLine,
  ArrowUp,
  Button,
  CalendarClock,
  Combobox,
  Command,
  CornerDownLeft,
  Dialog,
  File as FileIcon,
  Hash,
  Input,
  Kbd,
  Search,
  type Settings,
  Spinner,
  Tabs,
} from "@openbot/ui";
import type { AgentProfile } from "@openbot/ui/data";
import { AgentAvatar } from "@openbot/ui/features/agents/AgentAvatar";
import { useText } from "@openbot/ui/text";
import { Dynamic, type JSX } from "@solidjs/web";
import { matchesKeyboardEvent } from "@tanstack/hotkeys";
import { createEffect, createSignal, For, onCleanup, onSettled, Show, untrack } from "solid-js";
import { createScrollFades } from "./createScrollFades";
import { GlobalSearchPlush } from "./GlobalSearchPlush";
import {
  createGlobalSearchModel,
  GLOBAL_SEARCH_SECTION_LABEL,
  GLOBAL_SEARCH_TAB_LABEL,
  type GlobalSearchAction,
  type GlobalSearchChannel,
  type GlobalSearchFile,
  type GlobalSearchResult,
  type GlobalSearchRoutine,
  type GlobalSearchSection,
  isSearchTab,
  type MessageHit,
  type MessageResult,
  messagePreview,
  type PagedSearch,
  resultOf,
  type SearchTab,
  sectionOf,
} from "./global-search-model";
import { playDialogExit, trackDialogInput, trackResultHighlight, trackResultsHeight } from "./global-search-motion";
import { matchParts, snippetAround } from "./global-search-text";
import { VirtualListbox, type VirtualRowProps } from "./VirtualListbox";

export type {
  GlobalSearchAction,
  GlobalSearchChannel,
  GlobalSearchFile,
  GlobalSearchPage,
  GlobalSearchRoutine,
} from "./global-search-model";
export { messagePreview } from "./global-search-model";

interface GlobalSearchProps {
  open: boolean;
  openedByKeyboard?: boolean;
  isToggleShortcut?: (event: KeyboardEvent) => boolean;
  agents: AgentProfile[];
  channels?: GlobalSearchChannel[] | undefined;
  routines?: GlobalSearchRoutine[] | undefined;
  routinesLoading?: boolean;
  actions?: GlobalSearchAction[];
  onSearchMessages?: PagedSearch<MessageHit>;
  onSearchFiles?: PagedSearch<GlobalSearchFile> | undefined;
  onOpenChange: (open: boolean) => void;
  onSelectAgent: (agentId: string) => void;
  onSelectChannel?: (channelId: string) => void;
  onSelectMessage: (agentId: string, messageId: string) => void;
  onSelectRoutine?: (routine: GlobalSearchRoutine) => void;
}

const RESULT_HEIGHT = 36;
const SECTION_HEIGHT = 28;
const SPACED_SECTION_HEIGHT = 34;

function Highlighted(props: { text: string; query: string }) {
  return (
    <For each={matchParts(props.text, props.query)} keyed={false}>
      {(part) => (
        <Show when={part().match} fallback={part().text}>
          <mark class="global-search-match">{part().text}</mark>
        </Show>
      )}
    </For>
  );
}

function ResultHighlight(props: { onActiveRow: (row: HTMLElement | undefined) => void }) {
  let element: HTMLDivElement | undefined;
  let stop: (() => void) | undefined;
  onSettled(() => {
    const results = element?.parentElement;
    if (element && results) stop = trackResultHighlight(results, element, props.onActiveRow);
  });
  onCleanup(() => stop?.());
  return <div ref={element} class="global-search-highlight" aria-hidden="true" hidden />;
}

function ResultsBody(props: { children: JSX.Element; onResize: () => void }) {
  let element: HTMLDivElement | undefined;
  let stop: (() => void) | undefined;
  onSettled(() => {
    const results = element?.parentElement;
    if (element && results) stop = trackResultsHeight(results, element, props.onResize);
  });
  onCleanup(() => stop?.());
  return (
    <div ref={element} class="global-search-results-body">
      {props.children}
    </div>
  );
}

function DialogMotion(props: { dialog: () => HTMLElement | undefined; keyboard: boolean }) {
  onSettled(() => {
    const dialog = props.dialog();
    if (dialog) return trackDialogInput(dialog, props.keyboard);
  });
  onCleanup(() => {
    const dialog = props.dialog();
    if (dialog) playDialogExit(dialog);
  });
  return undefined;
}

function FilterPill() {
  let element: HTMLDivElement | undefined;
  let frame: number | undefined;
  onSettled(() => {
    frame = requestAnimationFrame(() => element?.removeAttribute("data-initializing"));
  });
  onCleanup(() => {
    if (frame !== undefined) cancelAnimationFrame(frame);
  });
  return <Tabs.Indicator ref={element} class="global-search-filter-pill" data-initializing="" />;
}

function SectionRow(props: { section: GlobalSearchSection; spaced: boolean; row: VirtualRowProps }) {
  const { t } = useText();
  return (
    <Combobox.Section class="global-search-section" data-spaced={props.spaced ? "" : undefined} {...props.row}>
      <span>{t(GLOBAL_SEARCH_SECTION_LABEL[props.section.key])}</span>
      <span class="global-search-section-count">
        {props.section.more
          ? t("conversation.globalSearch.countMore", { shown: props.section.total })
          : props.section.total}
      </span>
    </Combobox.Section>
  );
}

function ResultIcon(props: { icon: typeof Settings }) {
  return (
    <span class="global-search-icon" aria-hidden="true">
      <Dynamic component={props.icon} />
    </span>
  );
}

function NamedRow(props: { name: string; detail?: string | undefined; time?: string | undefined; query: string }) {
  return (
    <>
      <Combobox.ItemLabel class="global-search-result-title" dir="auto">
        <Highlighted text={props.name} query={props.query} />
      </Combobox.ItemLabel>
      <Show when={props.detail}>
        {(detail) => (
          <span class="global-search-result-detail" dir="auto">
            <Highlighted text={detail()} query={props.query} />
          </span>
        )}
      </Show>
      <Show when={props.time}>
        <span class="global-search-result-time">{props.time}</span>
      </Show>
    </>
  );
}

function MessageResultRow(props: { result: MessageResult; query: string }) {
  const { t } = useText();
  return (
    <>
      <span class="global-search-result-title" dir="auto">
        {props.result.agent.name}
      </span>
      <Show when={props.result.message.author === "you"}>
        <span class="global-search-result-author">{t("conversation.globalSearch.you")}</span>
      </Show>
      <Combobox.ItemLabel class="global-search-result-detail" dir="auto">
        <Highlighted text={snippetAround(messagePreview(props.result.message), props.query)} query={props.query} />
      </Combobox.ItemLabel>
      <span class="global-search-result-time">{props.result.message.time}</span>
    </>
  );
}

function ResultRow(props: { result: GlobalSearchResult; query: string }) {
  const result = untrack(() => props.result);
  switch (result.kind) {
    case "agent":
      return (
        <>
          <AgentAvatar agent={result.agent} motion="hover" class="global-search-avatar" />
          <NamedRow name={result.agent.name} detail={result.agent.title || result.agent.preview} query={props.query} />
        </>
      );
    case "channel":
      return (
        <>
          <ResultIcon icon={Hash} />
          <NamedRow name={result.channel.name} detail={result.channel.detail} query={props.query} />
        </>
      );
    case "message":
      return (
        <>
          <AgentAvatar agent={result.agent} motion="hover" class="global-search-avatar" />
          <MessageResultRow result={result} query={props.query} />
        </>
      );
    case "file":
      return (
        <>
          <ResultIcon icon={FileIcon} />
          <NamedRow name={result.file.name} detail={result.agent.name} time={result.file.time} query={props.query} />
        </>
      );
    case "routine":
      return (
        <>
          {result.agent ? (
            <AgentAvatar agent={result.agent} motion="hover" class="global-search-avatar" />
          ) : (
            <ResultIcon icon={CalendarClock} />
          )}
          <NamedRow name={result.routine.name} detail={result.routine.detail} query={props.query} />
        </>
      );
    case "action":
      return (
        <>
          <ResultIcon icon={result.action.icon} />
          <NamedRow name={result.action.label} detail={result.action.detail} query={props.query} />
        </>
      );
  }
}

export function GlobalSearch(props: GlobalSearchProps) {
  const { t } = useText();
  const openedByKeyboard = untrack(() => props.openedByKeyboard === true);
  const [tab, setTab] = createSignal<SearchTab>("all");
  const [query, setQuery] = createSignal("");
  let input: HTMLInputElement | undefined;
  let retryButton: HTMLButtonElement | undefined;
  let dialog: HTMLDivElement | undefined;
  let results: HTMLElement | undefined;
  let scrollToKey: ((key: string) => void) | undefined;
  const focused = document.activeElement;
  const opener = focused instanceof HTMLElement && focused !== document.body ? focused : undefined;
  let resultOpened = false;
  onCleanup(() => {
    if (resultOpened || !opener) return;
    requestAnimationFrame(() => {
      const current = document.activeElement;
      if (opener.isConnected && (!current || current === document.body)) opener.focus({ preventScroll: true });
    });
  });
  const scrollFades = createScrollFades();
  onCleanup(scrollFades.stop);

  const model = createGlobalSearchModel(props, tab, query);
  const { visibleTabs, normalizedQuery, sections, flatResults, firstKey, pending, failed, retry, nothingFound } = model;
  const searching = model.searching;
  createEffect(
    () => props.open,
    (open) => {
      if (!open) return;
      setTab("all");
      setQuery("");
      requestAnimationFrame(() => input?.focus());
    },
  );
  createEffect(
    () => `${tab()} ${normalizedQuery()}`,
    () => {
      if (results) results.scrollTop = 0;
    },
  );

  function activate(result: GlobalSearchResult | null | undefined): void {
    if (!result) return;
    resultOpened = true;
    props.onOpenChange(false);
    switch (result.kind) {
      case "agent":
        props.onSelectAgent(result.agent.id);
        return;
      case "channel":
        props.onSelectChannel?.(result.channel.id);
        return;
      case "message":
        props.onSelectMessage(result.agent.id, result.message.id);
        return;
      case "file":
        props.onSelectMessage(result.file.agentId, result.file.messageId);
        return;
      case "routine":
        props.onSelectRoutine?.(result.routine);
        return;
      case "action":
        result.action.run();
        return;
    }
  }

  const loadMore = model.loadMore;

  function followActiveRow(row: HTMLElement | undefined): void {
    if (row?.id) input?.setAttribute("aria-activedescendant", row.id);
    else input?.removeAttribute("aria-activedescendant");
  }

  function cycleTab(step: 1 | -1): void {
    const tabs = visibleTabs();
    const index = tabs.indexOf(tab());
    setTab(tabs[(index + step + tabs.length) % tabs.length] ?? "all");
  }

  function onInputKeyDown(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229 || event.key === "Process") return;
    if (event.key === "Tab" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      if (!event.shiftKey && retryButton?.isConnected) retryButton.focus();
      else cycleTab(event.shiftKey ? -1 : 1);
      return;
    }
    if (event.key === "Enter" && !input?.getAttribute("aria-activedescendant")) {
      const firstResult = flatResults()[0];
      if (!firstResult) return;
      event.preventDefault();
      activate(firstResult);
      return;
    }
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
    const index = Number(event.key) - 1;
    if (!Number.isInteger(index) || index < 0 || index > 8 || props.isToggleShortcut?.(event)) return;
    event.preventDefault();
    activate(flatResults()[index]);
  }

  return (
    <Dialog.Root open={props.open} onOpenChange={props.onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay class="global-search-overlay" data-instant={openedByKeyboard ? "" : undefined} />
        <Dialog.Content
          ref={(element) => (dialog = element)}
          class="global-search-dialog"
          data-instant={openedByKeyboard ? "" : undefined}
          aria-describedby={undefined}
          onKeyDown={(event) => {
            if (matchesKeyboardEvent(event, "Escape")) props.onOpenChange(false);
            else if (props.isToggleShortcut?.(event)) {
              event.preventDefault();
              if (!event.repeat) props.onOpenChange(false);
            }
          }}
        >
          <DialogMotion dialog={() => dialog} keyboard={openedByKeyboard} />
          <Dialog.Title class="sr-only">{t("conversation.globalSearch.title")}</Dialog.Title>
          <Combobox.Root<GlobalSearchResult, GlobalSearchSection>
            options={sections()}
            optionGroupChildren="items"
            open={true}
            modal={false}
            triggerMode="input"
            closeOnSelection={false}
            shouldFocusWrap={true}
            allowsEmptyCollection={true}
            noResetInputOnBlur={true}
            onInputChange={setQuery}
            defaultFilter={() => true}
            optionValue={(result) => result.key}
            optionTextValue={(result) => result.text}
            optionLabel={(result) => result.label}
            onChange={activate}
            virtualized={true}
          >
            <Combobox.Control class="global-search-control">
              <Search aria-hidden="true" />
              <Combobox.Input
                as={Input}
                ref={(element) => (input = element)}
                class="global-search-input"
                aria-label={t("conversation.globalSearch.title")}
                placeholder={t("common.search")}
                autocomplete="off"
                autocapitalize="none"
                spellcheck={false}
                onKeyDown={onInputKeyDown}
              />
              <Tabs.Root
                value={tab()}
                onChange={(value) => {
                  if (isSearchTab(value)) setTab(value);
                }}
                class="global-search-filters"
              >
                <Tabs.List aria-label={t("conversation.globalSearch.filter")}>
                  <FilterPill />
                  <For each={visibleTabs()}>
                    {(value) => <Tabs.Trigger value={value}>{t(GLOBAL_SEARCH_TAB_LABEL[value])}</Tabs.Trigger>}
                  </For>
                </Tabs.List>
              </Tabs.Root>
            </Combobox.Control>

            <Combobox.Content
              ref={(element) => {
                results = element;
                scrollFades.bind(element);
              }}
              class={["global-search-results", scrollFades.classes()]}
              onScroll={scrollFades.measure}
              onPointerDownOutside={(event) => {
                const target = event.detail.originalEvent.target;
                if (event.detail.isContextMenu || !(target instanceof Element)) return;
                if (dialog?.contains(target) || target.closest("[data-kb-top-layer]")) return;
                props.onOpenChange(false);
              }}
            >
              <ResultHighlight onActiveRow={followActiveRow} />
              <ResultsBody onResize={scrollFades.measure}>
                <Combobox.Listbox
                  aria-label={t("conversation.globalSearch.results")}
                  scrollToItem={(key) => scrollToKey?.(key)}
                  data-list={`${tab()} ${normalizedQuery()}`}
                >
                  {(collection) => (
                    <VirtualListbox
                      collection={collection()}
                      nodeKey={(node) => {
                        const group = sectionOf(node.rawValue);
                        return group ? `section:${group.key}` : node.key;
                      }}
                      scrollElement={() => results}
                      estimateSize={(node, index) =>
                        node.type === "item" ? RESULT_HEIGHT : index === 0 ? SECTION_HEIGHT : SPACED_SECTION_HEIGHT
                      }
                      registerScrollToItem={(scroll) => {
                        scrollToKey = scroll;
                      }}
                      onEndReached={loadMore()}
                      renderRow={(node, index, row) => (
                        <>
                          <Show when={sectionOf(node().rawValue)}>
                            {(group) => <SectionRow section={group()} spaced={index() > 0} row={row} />}
                          </Show>
                          <Show when={resultOf(node().rawValue)}>
                            {(result) => (
                              <Combobox.Item
                                item={node()}
                                class="global-search-result"
                                data-first={node().key === firstKey() ? "" : undefined}
                                {...row}
                              >
                                <ResultRow result={result()} query={query()} />
                                <Kbd class="global-search-result-enter" aria-hidden="true">
                                  <CornerDownLeft />
                                </Kbd>
                              </Combobox.Item>
                            )}
                          </Show>
                        </>
                      )}
                    />
                  )}
                </Combobox.Listbox>
                <Show when={searching() && !nothingFound()}>
                  <div class="global-search-status">
                    <Spinner size="sm" />
                    <span>{t("conversation.globalSearch.searching")}</span>
                  </div>
                </Show>
                <Show when={failed() && !pending()}>
                  <div class="global-search-status global-search-failed" role="alert">
                    <span>{t("conversation.globalSearch.failed")}</span>
                    <Button
                      ref={(element: HTMLButtonElement) => {
                        retryButton = element;
                      }}
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={retry}
                    >
                      {t("common.retry")}
                    </Button>
                  </div>
                </Show>
                <Show when={nothingFound()}>
                  <div class="global-search-empty">
                    <GlobalSearchPlush input={() => input} searching={pending()} />
                    {t("conversation.globalSearch.empty")}
                  </div>
                </Show>
              </ResultsBody>
            </Combobox.Content>
          </Combobox.Root>
          <div class="global-search-footer" aria-hidden="true">
            <span class="global-search-hint">
              <Kbd>
                <ArrowUp />
              </Kbd>
              <Kbd>
                <ArrowDown />
              </Kbd>
              {t("conversation.globalSearch.hint.navigate")}
            </span>
            <span class="global-search-hint">
              <Kbd>
                <CornerDownLeft />
              </Kbd>
              {t("conversation.globalSearch.hint.open")}
            </span>
            <span class="global-search-hint">
              <Kbd>
                <ArrowRightToLine />
              </Kbd>
              {t("conversation.globalSearch.hint.filter")}
            </span>
            <span class="global-search-hint">
              <Kbd>
                <Command />
              </Kbd>
              <Kbd>1–9</Kbd>
              {t("conversation.globalSearch.hint.jump")}
            </span>
            <span class="global-search-hint">
              <Kbd>{t("conversation.globalSearch.hint.escapeKey")}</Kbd>
              {t("conversation.globalSearch.hint.close")}
            </span>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
