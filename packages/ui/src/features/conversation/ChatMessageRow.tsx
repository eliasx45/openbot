import type { AttachmentSummary, AvatarColor, ConversationReaction, InstalledSkill } from "@openbot/contracts/ipc";
import {
  Bubble,
  BubbleContent,
  BubbleReactions,
  Button,
  Clock3,
  ContextMenu,
  MessageAvatar,
  MessageContent,
  MessageHeader,
  Pin,
} from "@openbot/ui";
import { Presence } from "@openbot/ui/presence";
import type { JSX } from "@solidjs/web";
import { children, createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { avatarHeadColor } from "../../bloub-avatar";
import type { AgentMessage, AgentProfile } from "../../data";
import { useText } from "../../text";
import { prefersReducedMotion } from "../../utils";
import { AgentAvatar } from "../agents/AgentAvatar";
import type { AttachmentDownloads, AttachmentMediaSource } from "./AttachmentCards";
import { chatBubbleColor, useBackdropBubbles } from "./BackdropBubbles";
import { watchBubbleHolds, watchChildHold } from "./bubble-holds";
import type { FileChipPeek } from "./FilePagePeek";
import type { ImageCopies } from "./ImageLightbox";
import type { MessageImageFile, MessagePages } from "./MarkdownMessageText";
import { conversationBubbleVariant, MessageBody } from "./MessageRendering";
import { solidBubbleTakesDarkText } from "./own-bubble";

export interface ChatMessageAuthor {
  kind: "you" | "agent" | "member";
  name: string;
  agent?: AgentProfile | undefined;
  avatarSeed?: string | undefined;
  chatColor?: AvatarColor | undefined;
  solidBubble?: boolean | undefined;
}

export interface ChatMessageRowProps {
  message: AgentMessage;
  author: ChatMessageAuthor;
  showAuthor?: boolean | undefined;
  showTime?: boolean | undefined;
  showFull?: boolean | undefined;
  open?: boolean | undefined;
  animate?: boolean;
  textAtOnce?: boolean | undefined;
  agents: AgentProfile[];
  skills?: InstalledSkill[] | undefined;
  referencedMessage?: AgentMessage | undefined;
  referencedAuthorName?: string | undefined;
  onOpenReference?: (() => void) | undefined;
  referenceState?: "loading" | "unavailable" | undefined;

  stillWorking?: boolean | undefined;
  reactions?: readonly ConversationReaction[] | undefined;
  reactionOverflowCount?: number | undefined;
  onRemoveReaction?: (() => void) | undefined;
  actions?: JSX.Element;
  menu?: (() => JSX.Element) | undefined;
  /** Fork (docs/fork/FEATURES.md, "Pin any message"): a small pin mark on a pinned message. */
  pinned?: boolean | undefined;
  children?: JSX.Element;
  steps?: JSX.Element;
  failedSteps?: JSX.Element;
  actionsBeside?: boolean | undefined;
  actionRow?: boolean | undefined;
  actionTime?: boolean | undefined;
  class?: string | undefined;
  "data-chat-search-message"?: string | undefined;
  onSelectAgent: (agentId: string) => void;
  onOpenLink: (url: string) => void;
  mailLinks?: boolean | undefined;
  onPreview: (attachment: AttachmentSummary) => void;
  onAttachmentAction: (attachment: AttachmentSummary, action: "open" | "reveal" | "download") => void;
  onOpenSharedFile?: ((path: string, asWritten?: string, cutPath?: string) => void) | undefined;
  onOpenWorkspaceFile?: ((path: string, asWritten?: string) => void) | undefined;
  onOpenQuote?: ((messageId: string, text: string) => void) | undefined;
  /** Fork (docs/fork/FEATURES.md #128): quote a file of the message in the message box. */
  onQuote?: ((messageId: string, text: string) => void) | undefined;
  onOpenTag?: ((kind: "tab" | "thread" | "dashboard", id: string) => void) | undefined;
  onDownload?: ((attachment: AttachmentSummary) => void) | undefined;
  mediaSource?: AttachmentMediaSource | undefined;
  imageCopies?: ImageCopies | undefined;
  downloads?: AttachmentDownloads | undefined;
  checkFileChip?: ((file: MessageImageFile) => Promise<boolean>) | undefined;
  previewFileChip?:
    | ((file: MessageImageFile, page: number, signal: AbortSignal) => Promise<FileChipPeek | null>)
    | undefined;
  loadImageFile?: ((file: MessageImageFile) => Promise<string | null>) | undefined;
  onDownloadImageFile?: ((file: MessageImageFile) => void) | undefined;
  macWindowControls?: boolean | undefined;
  remoteContent?: boolean | undefined;
  pages?: MessagePages | undefined;
}

function reactionKey({ actor, emoji }: ConversationReaction): string {
  return actor.kind === "agent" ? `agent:${actor.agentId}:${emoji}` : `user:${emoji}`;
}

export function ChatMessageRow(props: ChatMessageRowProps): JSX.Element {
  const { t } = useText();
  let reactionGroup: HTMLDivElement | undefined;
  createEffect(
    () => ({ messageId: props.message.id, keys: props.reactions?.map(reactionKey) }),
    ({ messageId, keys }, previous) => {
      if (!keys?.length || previous?.messageId !== messageId || !reactionGroup?.isConnected || prefersReducedMotion())
        return;
      for (const [index, key] of keys.entries()) {
        if (previous.keys?.includes(key)) continue;
        reactionGroup.children
          .item(index)
          ?.animate([{ scale: "0.86" }, { scale: "1.06", offset: 0.6 }, { scale: "1" }], {
            duration: 180,
            easing: "ease-out",
          });
      }
    },
  );
  const agentReactionLabel = ({ actor, emoji }: ConversationReaction) =>
    t("chat.row.agentReaction", {
      name:
        props.agents.find((agent) => actor.kind === "agent" && agent.id === actor.agentId)?.name ??
        t("chat.message.agentFallback"),
      emoji,
    });
  const own = () => props.author.kind === "you";
  const member = () => props.author.kind === "member";
  const person = () => own() || member();
  const variant = createMemo(() => conversationBubbleVariant(props.message));
  const seed = () => props.author.agent?.avatarSeed ?? props.author.avatarSeed;
  const backdropBubbles = useBackdropBubbles();
  const chatColor = () => chatBubbleColor(backdropBubbles(), props.author);
  const authorStyle = () => {
    const currentSeed = seed();
    const tint = chatColor();
    const styles = [
      own() || currentSeed === undefined
        ? undefined
        : `--message-author-color: ${avatarHeadColor(currentSeed, props.author.agent?.avatarHue ?? null, props.author.agent?.avatarColor ?? null)}`,
      tint === undefined ? undefined : `--message-chat-color: ${tint}`,
    ].filter((style) => style !== undefined);
    return styles.length > 0 ? styles.join("; ") : undefined;
  };
  const solidColor = () => {
    const tint = chatColor();
    return own() && props.author.solidBubble === true ? tint : undefined;
  };
  const bubbleClass = () => {
    const solid = solidColor();
    return {
      "message-bubble-member": member(),
      "message-bubble-colored": chatColor() !== undefined,
      "message-bubble-solid": solid !== undefined,
      "message-bubble-solid-dark-text": solid !== undefined && solidBubbleTakesDarkText(solid),
    };
  };
  const rowClass = () => [
    "message-entry",
    {
      "message-entry-animated": props.animate === true,
      "message-entry-user": person(),
      "message-entry-agent": !person(),
      "message-entry-with-author": props.showAuthor === true && !person(),
      "message-entry-actions-beside": beside(),
    },
    props.class,
  ];
  const onSelection = (event: MouseEvent) => {
    const selection = window.getSelection();
    return (
      selection !== null &&
      selection.rangeCount > 0 &&
      !selection.isCollapsed &&
      [...selection.getRangeAt(0).getClientRects()].some(
        (rect) =>
          event.clientX >= rect.left &&
          event.clientX <= rect.right &&
          event.clientY >= rect.top &&
          event.clientY <= rect.bottom,
      )
    );
  };
  const keepNativeMenu = (row: HTMLElement) => {
    let pressOnSelection: boolean | undefined;
    row.addEventListener(
      "pointerdown",
      (event) => {
        if (event.button === 2 || event.ctrlKey) pressOnSelection = onSelection(event);
      },
      { capture: true },
    );
    row.addEventListener(
      "contextmenu",
      (event) => {
        const selected = pressOnSelection ?? onSelection(event);
        pressOnSelection = undefined;
        if (!event.isTrusted) return;
        const target = event.target instanceof Element ? event.target : null;
        const link = Boolean(target?.closest("a[href]"));
        const image =
          target instanceof HTMLImageElement &&
          target.complete &&
          target.naturalWidth > 0 &&
          target.closest(".message-author-avatar, [aria-hidden='true'], [data-picture-menu]") === null;
        if (event.shiftKey || link || image || selected) event.stopPropagation();
      },
      { capture: true },
    );
  };
  const stillWorkingMark = (): JSX.Element => (
    <Show when={props.stillWorking}>
      <span class="message-still-working">
        <Clock3 aria-hidden="true" />
        {t("chat.row.stillWorking")}
      </span>
    </Show>
  );
  const markBelowBubble = () => props.actionRow === false || (beside() && own());
  const extra = children(() => props.children);
  const messageBody = (frame?: (content: JSX.Element, imagesOnly: () => boolean) => JSX.Element) => (
    <MessageBody
      frame={frame}
      showFull={props.showFull}
      open={props.open}
      animate={props.animate === true && props.textAtOnce !== true}
      stageMount={props.animate === true}
      arriving={props.animate}
      message={props.message}
      referencedMessage={props.referencedMessage}
      referencedAuthorName={props.referencedAuthorName}
      onOpenReference={props.onOpenReference}
      referenceState={props.referenceState}
      agents={props.agents}
      skills={props.skills}
      onSelectAgent={props.onSelectAgent}
      onOpenLink={props.onOpenLink}
      mailLinks={props.mailLinks}
      onPreview={props.onPreview}
      onAttachmentAction={props.onAttachmentAction}
      onOpenSharedFile={props.onOpenSharedFile}
      onOpenWorkspaceFile={props.onOpenWorkspaceFile}
      onOpenQuote={props.onOpenQuote}
      onQuote={props.onQuote}
      onOpenTag={props.onOpenTag}
      onDownload={props.onDownload}
      mediaSource={props.mediaSource}
      imageCopies={props.imageCopies}
      downloads={props.downloads}
      checkFileChip={props.checkFileChip}
      previewFileChip={props.previewFileChip}
      loadImageFile={props.loadImageFile}
      onDownloadImageFile={props.onDownloadImageFile}
      macWindowControls={props.macWindowControls}
      remoteContent={props.remoteContent}
      pages={props.pages}
    />
  );
  const [bubbleElement, setBubbleElement] = createSignal<HTMLDivElement>();
  const [stackElement, setStackElement] = createSignal<HTMLDivElement>();
  createEffect(bubbleElement, (element) => {
    if (!element) return undefined;
    return watchBubbleHolds(element, () => {
      const shell = element.parentElement?.closest(".message-shell");
      return shell ? [element, shell] : [element];
    });
  });
  createEffect(stackElement, (element) =>
    element ? watchChildHold(element, "message-media-before", "data-holds-media-before") : undefined,
  );
  const bubble = (content: JSX.Element): JSX.Element => (
    <Bubble
      ref={setBubbleElement}
      class={bubbleClass()}
      align={person() ? "end" : "start"}
      variant={variant()}
      data-author={person() ? "user" : "assistant"}
      data-streaming={props.message.streaming === true ? "" : undefined}
      data-pinned={props.pinned === true ? "" : undefined}
    >
      <BubbleContent>
        {content}
        {extra()}
      </BubbleContent>
      <Show when={markBelowBubble()}>{stillWorkingMark()}</Show>
      <Presence when={props.pinned === true}>
        <span class="message-pin-mark" role="img" aria-label={t("chat.row.pinned")} title={t("chat.row.pinned")}>
          <Pin aria-hidden="true" />
        </span>
      </Presence>
      <Show when={(props.reactions?.length ?? 0) > 0}>
        <BubbleReactions
          ref={reactionGroup}
          class="message-reaction-anchor"
          data-single={
            props.reactions?.length === 1 && !(props.reactionOverflowCount && props.reactionOverflowCount > 0)
              ? ""
              : undefined
          }
          align={person() ? "start" : "end"}
          overflowCount={props.reactionOverflowCount}
          role="group"
          aria-label={t("chat.row.reactions", {
            emoji: (props.reactions ?? []).map((reaction) => reaction.emoji).join(", "),
          })}
        >
          <For each={props.reactions ?? []} keyed={reactionKey}>
            {(reaction) => (
              <Show
                when={reaction().actor.kind === "user"}
                fallback={
                  <span
                    class="message-reaction-pill message-reaction-pill-readonly"
                    role="img"
                    aria-label={agentReactionLabel(reaction())}
                  >
                    <span aria-hidden="true">{reaction().emoji}</span>
                  </span>
                }
              >
                <Button
                  variant="ghost"
                  type="button"
                  class="message-reaction-pill"
                  aria-label={t("chat.row.removeReaction", { emoji: reaction().emoji })}
                  onClick={() => props.onRemoveReaction?.()}
                >
                  <span aria-hidden="true">{reaction().emoji}</span>
                </Button>
              </Show>
            )}
          </For>
        </BubbleReactions>
      </Show>
    </Bubble>
  );
  const beside = () => props.actionsBeside === true && !member();
  // Fork (hyper-smooth optimistic swap): while a user message is pending, MessageActions is not
  // mounted yet; reserve its settled width so .message-shell (flex-wrap) does not wrap onto a new
  // line and jump the row's height when the server ack mounts MessageActions.
  const pendingBesideWidth = () =>
    own() && beside() && props.message.id.startsWith("pending:")
      ? props.actionTime !== false
        ? "154px"
        : "80px"
      : undefined;
  const actionRow = (): JSX.Element => (
    <div class="message-action-row" style={pendingBesideWidth() ? { "min-width": pendingBesideWidth() } : undefined}>
      {props.failedSteps}
      {props.actions}
      <Show when={props.actionTime !== false && (!props.showAuthor || own())}>
        <time class="message-time" datetime={props.message.createdAt}>
          {props.message.time}
        </time>
      </Show>
      <Show when={props.message.receipt}>
        {(receipt) => (
          <span class="message-receipt" data-seen={receipt().seenTime === null ? undefined : ""}>
            {receipt().seenTime === null
              ? t("chat.receipt.waiting")
              : t("chat.receipt.seen", { time: receipt().seenTime ?? "" })}
          </span>
        )}
      </Show>
      <Show when={!markBelowBubble()}>{stillWorkingMark()}</Show>
    </div>
  );
  const body = (): JSX.Element => (
    <>
      <Show when={props.showAuthor && !person()}>
        <MessageAvatar class="message-author-avatar">
          <Show when={props.author.agent} fallback={<AgentAvatar seed={seed()} />}>
            {(agent) => (
              <Button
                variant="ghost"
                class="message-author-avatar-button"
                aria-label={t("chat.row.openChat", { name: props.author.name })}
                onClick={() => props.onSelectAgent(agent().id)}
              >
                <AgentAvatar agent={agent()} seed={seed()} />
              </Button>
            )}
          </Show>
        </MessageAvatar>
      </Show>
      <Show when={props.showAuthor === false && !person()}>
        <div class="message-author-gutter" aria-hidden="true" />
      </Show>
      <MessageContent>
        <Show when={props.showAuthor && !own()}>
          <MessageHeader class="message-author-name">
            <Show when={props.author.agent} fallback={<span>{props.author.name}</span>}>
              {(agent) => (
                <Button
                  variant="ghost"
                  class="message-author-name-button"
                  aria-label={t("chat.row.openChat", { name: props.author.name })}
                  onClick={() => props.onSelectAgent(agent().id)}
                >
                  {props.author.name}
                </Button>
              )}
            </Show>
            <Show when={props.showTime}>
              <time class="message-time" datetime={props.message.createdAt}>
                {props.message.time}
              </time>
            </Show>
          </MessageHeader>
        </Show>
        <div class="message-shell">
          <Show when={person()} fallback={bubble(messageBody())}>
            <div class="message-stack" ref={setStackElement}>
              {messageBody((content, imagesOnly) => (
                <Show when={!imagesOnly() || (props.reactions?.length ?? 0) > 0 || extra.toArray().length > 0}>
                  {bubble(content)}
                </Show>
              ))}
            </div>
          </Show>
          <Show when={props.actionRow !== false && beside()}>{actionRow()}</Show>
          {props.steps}
        </div>
        <Show when={props.actionRow !== false && !beside()}>{actionRow()}</Show>
      </MessageContent>
    </>
  );
  return (
    <ContextMenu.Root modal={false}>
      <ContextMenu.Trigger
        as="div"
        disabled={!props.menu}
        ref={keepNativeMenu}
        aria-keyshortcuts={props.menu ? "Shift+F10" : undefined}
        onKeyDown={(event: KeyboardEvent & { currentTarget: HTMLElement }) => {
          if (!props.menu) return;
          if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
          event.preventDefault();
          const bounds = event.currentTarget.getBoundingClientRect();
          event.currentTarget.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              clientX: bounds.left,
              clientY: bounds.top,
            }),
          );
        }}
        role="article"
        data-slot="message"
        data-align={person() ? "end" : "start"}
        aria-label={t("chat.row.label", { name: props.author.name })}
        data-author={person() ? "user" : "assistant"}
        data-chat-search-message={props["data-chat-search-message"]}
        data-has-reactions={(props.reactions?.length ?? 0) > 0 ? "" : undefined}
        style={[authorStyle(), props.menu ? undefined : "-webkit-touch-callout: default"]
          .filter((style) => style !== undefined)
          .join("; ")}
        class={["ui-message", ...rowClass()]}
      >
        {body()}
      </ContextMenu.Trigger>
      <Show when={props.menu}>{(menu) => <ContextMenu.Portal>{menu()()}</ContextMenu.Portal>}</Show>
    </ContextMenu.Root>
  );
}
