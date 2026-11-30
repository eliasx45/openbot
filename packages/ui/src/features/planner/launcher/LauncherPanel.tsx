// Fork (docs/fork/FEATURES.md, "⌥Space launcher", WP-LAUNCHER): the launcher's shell (lab RE-woday REPORT.md
// §2a): a row of tab pills whose active pill is fused to the capture capsule (FusedTabs, 83 ms whatever the
// distance, §3 #2), and the body card under it, whose content cross-blurs between tabs (CrossBlur, §3 #3). The
// capsule's typed date, tag and priority words get their chips at once (§3 #13).

import type { PlannerQuickToken } from "@openbot/contracts/planner-quick-add";
import { Button, Input } from "@openbot/ui";
import { CrossBlur } from "@openbot/ui/planner-motion/CrossBlur";
import { type FusedTab, FusedTabs } from "@openbot/ui/planner-motion/FusedTabs";
import type { JSX } from "@solidjs/web";
import { createMemo, For, Show } from "solid-js";

export interface LauncherPanelProps {
  tab: string;
  tabs: readonly FusedTab[];
  tabsLabel: string;
  onTab: (tab: string) => void;
  capture: JSX.Element;
  /** The body for a tab (rendered again while the old tab's body cross-blurs out); null: no card. */
  body: (tab: string) => JSX.Element;
  hasBody: boolean;
  /** Shown between the capsule and the body (the Ask hint, a capture's result line). */
  between?: JSX.Element;
  ref?: (element: HTMLDivElement) => void;
  state: "open" | "closed";
  onPointerDown?: (event: PointerEvent) => void;
}

export function LauncherPanel(props: LauncherPanelProps): JSX.Element {
  return (
    <div
      ref={props.ref}
      class="launcher-panel"
      data-tab={props.tab}
      data-state={props.state}
      onPointerDown={(event) => props.onPointerDown?.(event)}
    >
      <FusedTabs
        class="launcher-tabs"
        tabs={props.tabs}
        value={props.tab}
        onChange={props.onTab}
        label={props.tabsLabel}
      >
        {props.capture}
      </FusedTabs>
      {props.between}
      <Show when={props.hasBody}>
        <div class="launcher-body">
          <CrossBlur value={props.tab}>{(tab) => props.body(tab)}</CrossBlur>
        </div>
      </Show>
    </div>
  );
}

export interface LauncherCaptureProps {
  value: string;
  placeholder: string;
  label: string;
  icon: JSX.Element;
  tokens: readonly PlannerQuickToken[];
  escapeLabel: string;
  /** The keycap's text ("esc"). */
  escapeKey: string;
  onInput: (value: string, caret: number) => void;
  onKeyDown: (event: KeyboardEvent) => void;
  onCaret: (caret: number) => void;
  onEscape: () => void;
  inputRef: (element: HTMLInputElement) => void;
  mirrorRef?: (element: HTMLDivElement) => void;
}

interface MirrorPart {
  text: string;
  kind: string | null;
  start: number;
}

/** The typed text cut at the parser's tokens, for the chips behind it. */
export function launcherMirrorParts(value: string, tokens: readonly PlannerQuickToken[]): MirrorPart[] {
  const parts: MirrorPart[] = [];
  let cursor = 0;
  for (const token of [...tokens].sort((left, right) => left.start - right.start)) {
    if (token.start < cursor || token.end > value.length) continue;
    if (token.start > cursor) parts.push({ text: value.slice(cursor, token.start), kind: null, start: cursor });
    parts.push({ text: value.slice(token.start, token.end), kind: token.kind, start: token.start });
    cursor = token.end;
  }
  if (cursor < value.length) parts.push({ text: value.slice(cursor), kind: null, start: cursor });
  return parts;
}

/** The capture capsule: leading icon, the line (with the chips drawn behind it), and the esc keycap. */
export function LauncherCapture(props: LauncherCaptureProps): JSX.Element {
  let mirror: HTMLDivElement | undefined;
  const parts = createMemo(() => launcherMirrorParts(props.value, props.tokens));
  const caretOf = (input: HTMLInputElement) => input.selectionStart ?? input.value.length;
  return (
    <div class="launcher-capture">
      <span class="launcher-capture-icon" aria-hidden="true">
        {props.icon}
      </span>
      <div class="launcher-capture-field">
        <div
          ref={(element) => {
            mirror = element;
            props.mirrorRef?.(element);
          }}
          class="launcher-capture-mirror"
          aria-hidden="true"
        >
          <For each={parts()}>
            {(part) =>
              part.kind === null ? (
                <span data-start={part.start}>{part.text}</span>
              ) : (
                <mark class="launcher-token" data-kind={part.kind} data-start={part.start}>
                  {part.text}
                </mark>
              )
            }
          </For>
        </div>
        <Input
          ref={props.inputRef}
          class="launcher-capture-input"
          value={props.value}
          placeholder={props.placeholder}
          aria-label={props.label}
          autocomplete="off"
          autocapitalize="off"
          spellcheck={false}
          onInput={(event) => {
            const input = event.currentTarget;
            props.onInput(input.value, caretOf(input));
            if (mirror) mirror.scrollLeft = input.scrollLeft;
          }}
          onKeyDown={(event) => props.onKeyDown(event)}
          onKeyUp={(event) => props.onCaret(caretOf(event.currentTarget))}
          onClick={(event) => props.onCaret(caretOf(event.currentTarget))}
          onScroll={(event) => {
            if (mirror) mirror.scrollLeft = event.currentTarget.scrollLeft;
          }}
        />
      </div>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        class="launcher-escape"
        tabindex={-1}
        aria-label={props.escapeLabel}
        onClick={() => props.onEscape()}
      >
        {props.escapeKey}
      </Button>
    </div>
  );
}
