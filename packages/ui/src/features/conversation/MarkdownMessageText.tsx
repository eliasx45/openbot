import { tokenizeTableWithMath } from "@openbot/contracts/chat-table-math";
import { chatTermFenceId, chatTermFencePrefix, chatTermId } from "@openbot/contracts/chat-terms";
import { type FileChipPeek, FilePagePeek } from "./FilePagePeek";
import { maskEmphasisInMath } from "./inline-math-mask";
import { messageFence } from "./message-fences";

export type { FileChipPeek };

import { fileReferenceName, isFileReference } from "@openbot/brand/file-reference";
import { attachmentReferenceAt } from "@openbot/contracts/attachment-references";
import { nestedMarkdownFence } from "@openbot/contracts/chat-code-fence";
import { type ChatLink, parseChatLinkUrl } from "@openbot/contracts/chat-links";
import {
  blockChatMath,
  chatMathBlockInterrupts,
  chatMathBlockStart,
  chatMathStart,
  inlineChatMath,
} from "@openbot/contracts/chat-math";
import { type ChatPageToken, splitChatPages } from "@openbot/contracts/chat-page-links";
import { type DashboardPageBlocks, dashboardPageBlocks } from "@openbot/contracts/dashboard-page-document";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import { dashboardPageActionId, dashboardPageLinkId, mailLinkAddress } from "@openbot/contracts/ipc";
import { markdownImageName } from "@openbot/contracts/markdown-preview-text";
import { lexStreamedMarkdown, type StreamedMarkdown } from "@openbot/contracts/markdown-stream";
import { isLineBreakTag, replyTables, tableCellLines } from "@openbot/contracts/markdown-tables";
import { lexWrappedReply } from "@openbot/contracts/markdown-wrapper-tags";
import { isMaskedLinkTarget } from "@openbot/contracts/masked-text";
import { Button, Checkbox, Image as ImageIcon, InlineFileNameText, LayoutDashboard } from "@openbot/ui";
import { ReferenceChip } from "@openbot/ui/reference-chip";
import { Dynamic, type JSX } from "@solidjs/web";
import { Marked, type MarkedExtension, type Token, Tokenizer, type Tokens, type TokensList } from "marked";
import markedCjkFriendly from "marked-cjk-friendly";
import { createEffect, createMemo, createSignal, For, Match, Show, Switch, untrack } from "solid-js";
import { ScrollEdges } from "../../components/ScrollEdges";
import { blockDirectionOverride, textDirection } from "../../content-direction";
import type { ComposerAgent } from "../../data";
import { useText } from "../../text";
import { AgentAvatar } from "../agents/AgentAvatar";
import { AttachmentReferenceVisual, attachmentReferenceTone } from "./AttachmentReference";
import { CodeBlock, type MessageCodeBlock } from "./CodeBlock";
import { CodePreview } from "./CodePreview";
import { ComparisonTable } from "./ComparisonTable";
import { useCodePreviewKind } from "./chat-chart-view";
import { DataTable, TableRows } from "./DataTable";
import { MathFormula } from "./MathFormula";
import { linkTitle, MessageLink, RichMessageText, type RichMessageTextProps, safeBrowserUrl } from "./RichMessageText";
import { createStagedBlocks, estimateBlock, partInView } from "./staged-blocks";
import {
  sameStreamingTailOffsets,
  streamingTailInside,
  streamingTailOffsets,
  streamingTrailReach,
  useStreamingReveal,
} from "./streamingReveal";
import { type ChatTerms, ChatTermsContext, createChatTerms, TermChip, useChatTerms } from "./TermChip";

export interface MessagePages {
  ids: ReadonlySet<string>;
  render: (messageId: string) => JSX.Element;
}

type MarkdownMessageTextProps = Omit<RichMessageTextProps, "showCitationFooter"> & {
  checkFileChip?: ((file: MessageImageFile) => Promise<boolean>) | null | undefined;
  previewFileChip?:
    | ((file: MessageImageFile, page: number, signal: AbortSignal) => Promise<FileChipPeek | null>)
    | undefined;
  terms?: ChatTerms | undefined;
  stageMount?: boolean | undefined;
  onStaged?: (() => void) | undefined;
  agentReply?: boolean;
  agentText?: boolean | undefined;
  showCitationFooter?: boolean;
  streaming?: boolean;
  arriving?: boolean | undefined;
  cut?: boolean | undefined;
  pages?: MessagePages | undefined;
  chatLinkAgent?: ((link: ChatLink) => ComposerAgent | undefined) | undefined;
  imagesAsLinks?: boolean | undefined;
  onOpenImage?: ((image: HTMLImageElement) => void) | undefined;
  excerpt?: boolean | undefined;
  document?: boolean | undefined;
  math?: boolean | undefined;
  onAction?: ((action: string, label: string) => void) | undefined;
  actionState?: ((action: string) => MarkdownActionState | undefined) | undefined;
  mailLinks?: boolean | undefined;
};

export type MarkdownActionState = "chosen" | "other";

const PRIMARY_ACTION_TITLE = "primary";

type MarkdownContentProps = Omit<
  MarkdownMessageTextProps,
  "body" | "showCitationFooter" | "streaming" | "streamingTailAfter" | "agentReply" | "agentText" | "cut"
> & {
  fromAgent?: boolean | undefined;
  lineBreakTags?: boolean | undefined;
  fileDirectory: FileDirectoryContext | null;
};

interface FileDirectoryContext {
  path: string;
  kind: "shared" | "workspace";
}

interface MarkdownTokenByType {
  heading: Tokens.Heading;
  paragraph: Tokens.Paragraph;
  blockquote: Tokens.Blockquote;
  list: Tokens.List;
  code: Tokens.Code;
  table: Tokens.Table;
  text: Tokens.Text;
  strong: Tokens.Strong;
  em: Tokens.Em;
  del: Tokens.Del;
  codespan: Tokens.Codespan;
  link: Tokens.Link;
  image: Tokens.Image;
  escape: Tokens.Escape;
  blockMath: MathToken;
  inlineMath: MathToken;
  attachmentTag: AttachmentTagToken;
  chatPage: ChatPageToken;
}

interface AttachmentTagToken extends Tokens.Generic {
  type: "attachmentTag";
  text: string;
  attachmentId: string;
}

interface MathToken extends Tokens.Generic {
  type: "blockMath" | "inlineMath";
  text: string;
  display: boolean;
}

const cjkEmphasis = markedCjkFriendly().tokenizer;
const mathOptions: MarkedExtension = {
  tokenizer: {
    table(source) {
      const tokenize = (text: string) => Tokenizer.prototype.table.call(this, text);
      return tokenizeTableWithMath(source, this.rules.block.table, tokenize, this.lexer);
    },
    emStrong(source, masked, previous) {
      const mathMasked = maskEmphasisInMath(source, masked);
      const cjk = cjkEmphasis?.emStrong ? cjkEmphasis.emStrong.call(this, source, mathMasked, previous) : false;
      return cjk === false ? Tokenizer.prototype.emStrong.call(this, source, mathMasked, previous) : cjk;
    },
    del(source, masked, previous) {
      const mathMasked = maskEmphasisInMath(source, masked);
      const cjk = cjkEmphasis?.del ? cjkEmphasis.del.call(this, source, mathMasked, previous) : false;
      return cjk === false ? Tokenizer.prototype.del.call(this, source, mathMasked, previous) : cjk;
    },
    lheading(source) {
      const heading = this.rules.block.lheading.exec(source);
      return heading && chatMathBlockInterrupts(source, heading[0].length) ? undefined : false;
    },
  },
  extensions: [
    {
      name: "blockMath",
      level: "block",
      start: chatMathBlockStart,
      tokenizer(source): MathToken | undefined {
        const math = blockChatMath(source);
        if (math) return { type: "blockMath", raw: math.raw, text: math.tex, display: true };
      },
    },
    {
      name: "inlineMath",
      level: "inline",
      start: chatMathStart,
      tokenizer(source): MathToken | undefined {
        const math = inlineChatMath(source);
        if (math) return { type: "inlineMath", raw: math.raw, text: math.tex, display: math.display };
      },
    },
  ],
};

const options: MarkedExtension = {
  gfm: true,
  breaks: true,
  tokenizer: {
    fences(source) {
      const fence = nestedMarkdownFence(source);
      return fence ? { type: "code", ...fence } : false;
    },
  },
  extensions: [
    {
      name: "attachmentTag",
      level: "inline",
      start: (source) => source.indexOf("@["),
      tokenizer(source): AttachmentTagToken | undefined {
        const reference = attachmentReferenceAt(source);
        if (!reference) return undefined;
        return {
          type: "attachmentTag",
          raw: reference.marker,
          text: reference.name,
          attachmentId: reference.attachmentId,
        };
      },
    },
  ],
};
const markdown = new Marked(options, mathOptions);
const markdownWithoutMath = new Marked(options, markedCjkFriendly());
const replyMarkdown = new Marked(options, mathOptions, replyTables, {
  tokenizer: {
    table(source) {
      const tokenize = (text: string) => {
        const table = replyTables.tokenizer?.table?.call(this, text);
        return table === false ? Tokenizer.prototype.table.call(this, text) : table;
      };
      return tokenizeTableWithMath(source, this.rules.block.table, tokenize, this.lexer);
    },
  },
});

const VOID_HTML_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);

const EXCERPT_BLOCK_LIMIT = 4;

function tokenIs<K extends keyof MarkdownTokenByType>(token: Token, type: K): token is MarkdownTokenByType[K] {
  return token.type === type;
}

function headingLevel(depth: number): 1 | 2 | 3 | 4 | 5 | 6 {
  if (depth <= 1) return 1;
  if (depth === 2) return 2;
  if (depth === 3) return 3;
  if (depth === 4) return 4;
  if (depth === 5) return 5;
  return 6;
}

const LEXER_CACHE_LIMIT = 200;
const LEXER_CACHE_CHARACTERS = 2 * 1024 * 1024;

class LexerCache<T> {
  readonly #entries = new Map<string, T>();
  #characters = 0;

  get(body: string): T | undefined {
    return this.#entries.get(body);
  }

  set(body: string, tokens: T): void {
    if (body.length > LEXER_CACHE_CHARACTERS || this.#entries.has(body)) return;
    this.#entries.set(body, tokens);
    this.#characters += body.length;
    for (const oldest of this.#entries.keys()) {
      if (this.#entries.size <= LEXER_CACHE_LIMIT && this.#characters <= LEXER_CACHE_CHARACTERS) break;
      this.#entries.delete(oldest);
      this.#characters -= oldest.length;
    }
  }
}

const lexerCache = new LexerCache<TokensList>();
const inlineLexerCache = new LexerCache<Token[]>();

function parserName(parser: Marked) {
  if (parser === replyMarkdown) return "reply";
  return parser === markdownWithoutMath ? "no-math" : "text";
}

function lexBlockTokens(body: string, parser = markdown, fromAgent = false): TokensList {
  const key = `${parserName(parser)}${fromAgent ? "+agent" : ""}:${body}`;
  const cached = lexerCache.get(key);
  if (cached) return cached;
  const tokens = (fromAgent ? lexWrappedReply(parser, body) : undefined) ?? parser.lexer(body);
  lexerCache.set(key, tokens);
  return tokens;
}

function lexInlineTokens(body: string, parser = markdown): Token[] {
  const key = `${parserName(parser)}:${body}`;
  const cached = inlineLexerCache.get(key);
  if (cached) return cached;
  const tokens = parser.Lexer.lexInline(body, parser.defaults);
  inlineLexerCache.set(key, tokens);
  return tokens;
}

export function replyTokens(body: string): Token[] {
  return lexBlockTokens(body, replyMarkdown, true);
}

export function sentMessageTokens(body: string): Token[] {
  return lexBlockTokens(body);
}

export function markdownBlocks(body: string): DashboardPageBlocks {
  return dashboardPageBlocks(lexBlockTokens(body));
}

export function MarkdownMessageText(props: MarkdownMessageTextProps) {
  const terms =
    untrack(() => props.terms) ??
    useChatTerms() ??
    createChatTerms(
      () => props.body,
      () => props.streaming !== true,
    );
  let streamed: StreamedMarkdown | undefined;
  const fromAgentText = () => props.agentReply === true || props.agentText === true;
  const tokens = createMemo(() => {
    const parser = props.math === false ? markdownWithoutMath : props.agentReply ? replyMarkdown : markdown;
    const fromAgent = fromAgentText();
    if (props.streaming !== true) {
      streamed = undefined;
      const wrapped = fromAgent && props.cut ? lexWrappedReply(parser, props.body, { previous: undefined }) : undefined;
      return wrapped ?? lexBlockTokens(props.body, parser, fromAgent);
    }
    const body = props.body.replace(/\r\n?/gu, "\n");
    const wrapped = fromAgent ? lexWrappedReply(parser, body, { previous: streamed }) : undefined;
    const tokens = wrapped ?? lexStreamedMarkdown(parser, body, streamed);
    streamed = { body, tokens, parser };
    return tokens;
  });
  const shownTokens = createMemo(() => {
    const all = tokens();
    if (props.excerpt)
      return all.filter((token) => token.type !== "space" && token.type !== "def").slice(0, EXCERPT_BLOCK_LIMIT);
    return splitChatPages(all, props.pages?.ids);
  });
  let spacer: HTMLDivElement | undefined;
  const staged = createStagedBlocks(shownTokens, {
    enabled: untrack(() => props.stageMount === true),
    viewHeight: () => window.innerHeight,
    restInView: () => partInView(spacer),
    onDone: () => props.onStaged?.(),
    estimate(token) {
      if (tokenIs(token, "code")) return estimateBlock({ type: "code", code: token.text, language: token.lang ?? "" });
      if (tokenIs(token, "table"))
        return { cost: (token.rows.length + 1) * token.header.length * 40, height: (token.rows.length + 1) * 42 + 64 };
      return estimateBlock({ type: "text", text: token.raw });
    },
  });
  const stagedTokens = createMemo(() =>
    staged.count() >= shownTokens().length ? shownTokens() : shownTokens().slice(0, staged.count()),
  );
  const fileDirectory = createMemo(() => (props.document || props.agentReply ? null : messageFileDirectory(tokens())), {
    equals: (previous, next) => previous?.path === next?.path && previous?.kind === next?.kind,
  });
  const contentProps = createMemo(
    (): MarkdownContentProps => ({
      checkFileChip: props.checkFileChip,
      previewFileChip: props.previewFileChip,
      fromAgent: fromAgentText(),
      pages: props.pages,
      chatLinkAgent: props.chatLinkAgent,
      imagesAsLinks: props.imagesAsLinks,
      document: props.document,
      math: props.math,
      excerpt: props.excerpt,
      arriving: props.arriving,
      onOpenImage: props.onOpenImage,
      agents: props.agents,
      skills: props.skills,
      attachments: props.attachments,
      citations: props.citations,
      onSelectAgent: props.onSelectAgent,
      onOpenLink: props.onOpenLink,
      onOpenAttachment: props.onOpenAttachment,
      onOpenSharedFile: props.onOpenSharedFile,
      onOpenWorkspaceFile: props.onOpenWorkspaceFile,
      onOpenQuote: props.onOpenQuote,
      onOpenTag: props.onOpenTag,
      linkFavicons: props.linkFavicons,
      remoteContent: props.remoteContent,
      onAction: props.onAction,
      actionState: props.actionState,
      mailLinks: props.mailLinks,
      fileDirectory: fileDirectory(),
    }),
  );

  return (
    <ChatTermsContext value={terms}>
      <MarkdownBlocks
        tokens={stagedTokens()}
        agentReply={props.agentReply}
        linkDefinitions={JSON.stringify(tokens().links)}
        content={contentProps()}
        streaming={props.streaming}
        streamingTailAfter={props.streamingTailAfter}
      />
      <Show when={props.showCitationFooter !== false && (props.citations?.length ?? 0) > 0}>
        <RichMessageText {...contentProps()} body="" />
      </Show>
      <Show when={staged.restHeight() > 0}>
        <div ref={(el) => (spacer = el)} style={{ height: `${staged.restHeight()}px` }} />
      </Show>
    </ChatTermsContext>
  );
}

export function MarkdownInlineText(
  props: Omit<MarkdownMessageTextProps, "showCitationFooter" | "streaming" | "streamingTailAfter" | "math">,
) {
  const tokens = createMemo(() => lexInlineTokens(props.body));
  const contentProps = (): MarkdownContentProps => ({
    imagesAsLinks: props.imagesAsLinks,
    onOpenImage: props.onOpenImage,
    agents: props.agents,
    skills: props.skills,
    attachments: props.attachments,
    citations: props.citations,
    onSelectAgent: props.onSelectAgent,
    onOpenLink: props.onOpenLink,
    onOpenAttachment: props.onOpenAttachment,
    onOpenSharedFile: props.onOpenSharedFile,
    onOpenWorkspaceFile: props.onOpenWorkspaceFile,
    onOpenQuote: props.onOpenQuote,
    onOpenTag: props.onOpenTag,
    linkFavicons: props.linkFavicons,
    remoteContent: props.remoteContent,
    mailLinks: props.mailLinks,
    fileDirectory: messageFileDirectory(tokens()),
  });
  return <MarkdownInline tokens={tokens()} content={contentProps()} />;
}

interface RenderedToken {
  index: number;
  token: Token;
  streaming: boolean;
}

function createTailOffsets(tokens: () => readonly { raw: string }[], after: () => number | undefined) {
  const trail = useStreamingReveal();
  return createMemo(
    () => {
      const offset = after();
      if (offset === undefined) return [];
      return streamingTailOffsets(
        tokens().map((token) => token.raw.length),
        offset,
        streamingTrailReach(trail?.() ?? []),
      );
    },
    { equals: sameStreamingTailOffsets },
  );
}

function tailInside(token: Token, children: readonly Token[] | undefined, after: number | undefined) {
  return children ? streamingTailInside(token.raw, children, after) : after;
}

function isClosedFencedCode(raw: string): boolean {
  const opening = /^( {0,3})(`{3,}|~{3,})/u.exec(raw);
  if (!opening?.[2]) return false;
  const fence = opening[2];
  const closing = new RegExp(`\\n {0,3}${fence[0]}{${fence.length},}[ \\t]*\\n*$`, "u");
  return closing.test(raw);
}

function hiddenTermMarkup(token: Token, streaming: boolean): boolean {
  if (tokenIs(token, "code")) {
    if (chatTermFenceId(token.lang) !== null) return true;
    return streaming && token.text === "" && chatTermFencePrefix(token.lang) && !isClosedFencedCode(token.raw);
  }
  return streaming && tokenIs(token, "paragraph") && /^ {0,3}`{1,2}\s*$/u.test(token.raw);
}

function MarkdownBlocks(props: {
  tokens: Token[];
  linkDefinitions: string;
  agentReply?: boolean | undefined;
  content: MarkdownContentProps;
  streaming?: boolean | undefined;
  streamingTailAfter?: number | undefined;
}) {
  const tokens = createMemo(() => props.tokens);
  const directories = createMemo(() => (props.agentReply ? replyFileDirectories(tokens()) : undefined));
  const tailAfter = createTailOffsets(tokens, () => props.streamingTailAfter);
  const renderedTokens = createMemo<{ linkDefinitions: string; items: RenderedToken[] }>((previous) => {
    const values = tokens();
    const linkDefinitions = props.linkDefinitions;
    const earlierItems = previous && previous.linkDefinitions === linkDefinitions ? previous.items : [];
    const streamingTokenIndex = activeStreamingBlockTokenIndex(values);
    const items: RenderedToken[] = [];
    for (const [index, token] of values.entries()) {
      if (token.type === "space" || token.type === "def") continue;
      const streaming = props.streaming === true && index === streamingTokenIndex;
      if (hiddenTermMarkup(token, streaming)) continue;
      const earlier = earlierItems[items.length];
      items.push(
        earlier?.index === index &&
          earlier.token.raw === token.raw &&
          earlier.token.type === token.type &&
          earlier.streaming === streaming
          ? earlier
          : { index, token, streaming },
      );
    }
    return { linkDefinitions, items };
  });
  return (
    <For each={renderedTokens().items} keyed={false}>
      {(item) => {
        const tokenOf = <K extends keyof MarkdownTokenByType>(type: K): MarkdownTokenByType[K] | undefined => {
          const token = item().token;
          if (tokenIs(token, type)) return token;
        };
        const content = createMemo(() => {
          const directory = directories()?.get(item().index);
          return directory ? { ...props.content, fileDirectory: directory } : props.content;
        });
        const after = () => tailAfter()[item().index];
        const streamingContainer = () => {
          const { token, streaming } = item();
          return (
            streaming &&
            (tokenIs(token, "list") || tokenIs(token, "blockquote")) &&
            !containerClosesFinalNestedTable(token)
          );
        };
        return (
          <Switch>
            <Match when={tokenOf("code")}>
              {(token) => <MarkdownCode token={token()} content={content()} streaming={item().streaming} />}
            </Match>
            <Match when={tokenOf("table")}>
              {(token) => (
                <MarkdownTable
                  token={token()}
                  content={content()}
                  streaming={item().streaming}
                  agentReply={props.agentReply}
                />
              )}
            </Match>
            <Match when={tokenOf("list")}>
              {(token) => (
                <MarkdownList
                  token={token()}
                  content={content()}
                  linkDefinitions={props.linkDefinitions}
                  streaming={streamingContainer()}
                  streamingTailAfter={after()}
                />
              )}
            </Match>
            <Match when={tokenOf("blockquote")}>
              {(token) => (
                <blockquote
                  dir={tokensDirection(token().tokens)}
                  data-holds-table={holdsTableAttribute(token().tokens)}
                >
                  <MarkdownBlocks
                    tokens={token().tokens}
                    content={content()}
                    linkDefinitions={props.linkDefinitions}
                    streaming={streamingContainer()}
                    streamingTailAfter={tailInside(token(), token().tokens, after())}
                  />
                </blockquote>
              )}
            </Match>
            <Match when={tokenOf("chatPage")?.messageId} keyed>
              {(messageId) => (
                <div class="message-markdown-page">{untrack(() => content().pages)?.render(messageId)}</div>
              )}
            </Match>
            <Match when={tokenOf("paragraph")}>
              {(token) => (
                <p dir={proseDirection(token().tokens)}>
                  <MarkdownInline
                    tokens={token().tokens}
                    content={content()}
                    streaming={item().streaming}
                    streamingTailAfter={tailInside(token(), token().tokens, after())}
                  />
                </p>
              )}
            </Match>
            <Match when={item()} keyed>
              {(block) => (
                <MarkdownTextBlock
                  token={block.token}
                  content={content()}
                  streaming={block.streaming}
                  streamingTailAfter={after()}
                />
              )}
            </Match>
          </Switch>
        );
      }}
    </For>
  );
}

function MarkdownCode(props: { token: Tokens.Code; content: MarkdownContentProps; streaming: boolean }) {
  const codePreviewKind = useCodePreviewKind();
  const block = createMemo((): MessageCodeBlock => {
    const [language = "", ...name] = props.token.lang?.trim().split(/\s+/u) ?? [];
    const filename = name.join(" ");
    return { type: "code", language, code: props.token.text, ...(filename ? { filename } : {}) };
  });
  const preview = createMemo(
    () => {
      const kind = codePreviewKind(block().language);
      return kind && { kind, source: props.streaming ? undefined : props.token.raw };
    },
    { equals: (previous, next) => previous?.kind === next?.kind && previous?.source === next?.source },
  );
  const streamedIn = createMemo((earlier: boolean | undefined) => earlier === true || props.streaming);
  let arrivalTaken = false;
  const takeArrival = () => {
    const first = !arrivalTaken && (props.content.arriving === true || streamedIn());
    arrivalTaken = true;
    return first;
  };
  return (
    <Switch fallback={<CodeBlock block={block()} streaming={props.streaming} document={props.content.document} />}>
      <Match when={props.content.excerpt}>
        <pre class="message-markdown-excerpt-code" dir="ltr">
          <code>{props.token.text}</code>
        </pre>
      </Match>
      <Match when={!props.streaming && props.content.math !== false && block().language.toLowerCase() === "math"}>
        <MathFormula tex={props.token.text} raw={props.token.raw} display block />
      </Match>
      <Match when={messageFence(block().language)} keyed>
        {(fence) => <Dynamic component={fence} code={block().code} streaming={props.streaming} />}
      </Match>
      <Match when={preview()} keyed>
        {({ kind }) => (
          <CodePreview
            block={block()}
            kind={kind}
            document={props.content.document}
            streaming={props.streaming}
            takeArrival={takeArrival}
            onOpenLink={props.content.onOpenLink}
            remoteContent={props.content.remoteContent}
          />
        )}
      </Match>
    </Switch>
  );
}

function MarkdownTextBlock(props: {
  token: Token;
  content: MarkdownContentProps;
  streaming?: boolean;
  streamingTailAfter?: number | undefined;
}) {
  const token = props.token;
  switch (token.type) {
    case "heading": {
      if (!tokenIs(token, "heading")) return token.raw;
      const level = headingLevel(token.depth);
      return (
        <Dynamic
          component={`h${level}`}
          class="message-markdown-heading"
          data-level={level}
          dir={proseDirection(token.tokens)}
        >
          <MarkdownInline
            tokens={token.tokens}
            content={props.content}
            streaming={props.streaming}
            streamingTailAfter={tailInside(token, token.tokens, props.streamingTailAfter)}
          />
        </Dynamic>
      );
    }
    case "blockMath": {
      if (!tokenIs(token, "blockMath")) return token.raw;
      return <MathFormula tex={token.text} raw={token.raw} display block />;
    }
    case "hr":
      return <hr />;
    case "html":
      return (
        <span class="message-markdown-raw-html" dir="ltr">
          {token.raw}
        </span>
      );
    case "text": {
      if (!tokenIs(token, "text")) return token.raw;
      return token.tokens ? (
        <MarkdownInline
          tokens={token.tokens}
          content={props.content}
          streaming={props.streaming}
          streamingTailAfter={tailInside(token, token.tokens, props.streamingTailAfter)}
        />
      ) : (
        <RichText
          body={token.text}
          content={props.content}
          streaming={props.streaming}
          streamingTailAfter={props.streamingTailAfter}
        />
      );
    }
    default:
      return (
        <RichText
          body={token.raw}
          content={props.content}
          streaming={props.streaming}
          streamingTailAfter={props.streamingTailAfter}
        />
      );
  }
}

function MarkdownList(props: {
  token: Tokens.List;
  linkDefinitions: string;
  content: MarkdownContentProps;
  streaming?: boolean;
  streamingTailAfter?: number | undefined;
}) {
  const items = createMemo(() => props.token.items);
  const tailAfter = createTailOffsets(items, () =>
    streamingTailInside(props.token.raw, props.token.items, props.streamingTailAfter),
  );
  const listTag = () => (props.token.ordered ? "ol" : "ul");
  const listStart = () => (props.token.start === "" ? undefined : props.token.start);
  const markerWidth = () => {
    const start = listStart();
    return start === undefined ? undefined : `${String(start + items().length - 1).length}ch`;
  };
  const direction = createMemo(() => tokensDirection(items()));
  const listHoldsTable = createMemo(() => holdsTableAttribute(items().flatMap((item) => item.tokens)));
  return (
    <Dynamic
      component={listTag()}
      start={listStart()}
      style={{ "--message-list-marker-width": markerWidth() }}
      dir={direction()}
      data-holds-table={listHoldsTable()}
    >
      <For each={items()} keyed={false}>
        {(item, index) => {
          const children = createMemo(() => item().tokens.filter((child) => child.type !== "checkbox"));
          const hasTable = createMemo(() => holdsTableAttribute(children()));
          const streaming = () => props.streaming === true && index === items().length - 1;
          const blocks = () => (
            <MarkdownBlocks
              tokens={children()}
              linkDefinitions={props.linkDefinitions}
              content={props.content}
              streaming={streaming()}
              streamingTailAfter={tailInside(item(), children(), tailAfter()[index])}
            />
          );
          return (
            <li
              class={item().task ? "message-markdown-task" : undefined}
              dir={blockDirectionOverride(blocksProseText(children())) ?? "auto"}
              data-holds-table={hasTable()}
            >
              <Show when={item().task} fallback={blocks()}>
                <Checkbox
                  class="message-markdown-checkbox"
                  checked={item().checked === true}
                  disabled
                  aria-label={item().text}
                />
                <div class="message-markdown-task-body" data-holds-table={hasTable()}>
                  {blocks()}
                </div>
              </Show>
            </li>
          );
        }}
      </For>
    </Dynamic>
  );
}

function MarkdownTable(props: {
  token: Tokens.Table;
  content: MarkdownContentProps;
  streaming: boolean;
  agentReply?: boolean | undefined;
}) {
  const table = createMemo<Tokens.Table>((earlier) => ({
    ...props.token,
    header: keptCells(earlier?.header, props.token.header),
    rows: props.token.rows.map((row, index) => keptCells(earlier?.rows[index], row)),
  }));
  const headers = createMemo(() => table().header);
  const rows = createMemo(() => table().rows);
  const streamingCellIndex = createMemo(() =>
    props.streaming === true ? activeStreamingTableCellIndex(props.token) : -1,
  );
  const { t } = useText();
  const replyTable = createMemo(() => props.agentReply && headers().length > 1 && rows().length > 0);
  const comparison = createMemo(
    () =>
      replyTable() &&
      headers().length >= 3 &&
      rows().every((row) => row.slice(1).every((cell) => cell.text === "✓" || cell.text === "—")),
  );
  const lineBreakContent = createMemo((): MarkdownContentProps => ({ ...props.content, lineBreakTags: true }));
  const renderCell = (cell: Tokens.TableCell) => (
    <MarkdownInline
      tokens={cell.tokens}
      content={props.content.fromAgent && tableCellLines(cell.text).length > 1 ? lineBreakContent() : props.content}
      streaming={cell === rows().at(-1)?.[streamingCellIndex()]}
    />
  );
  return (
    <Switch
      fallback={
        <ScrollEdges
          axis="x"
          class="message-table-frame message-markdown-table-frame"
          viewClass="message-markdown-table-scroll"
          label={t("chat.table.data")}
        >
          <table
            class="message-markdown-table"
            style={`--message-markdown-table-columns: ${headers().length}`}
            dir={cellsDirection([...headers(), ...rows().flat()])}
          >
            <TableRows table={table()} renderCell={renderCell} cellDirection={cellDirectionOverride} />
          </table>
        </ScrollEdges>
      }
    >
      <Match when={comparison()}>
        <ComparisonTable table={table()} renderCell={renderCell} />
      </Match>
      <Match when={replyTable()}>
        <DataTable table={table()} renderCell={renderCell} />
      </Match>
    </Switch>
  );
}

function keptCells(earlier: Tokens.TableCell[] | undefined, cells: Tokens.TableCell[]): Tokens.TableCell[] {
  if (!earlier) return cells;
  const next = cells.map((cell, index) => {
    const before = earlier[index];
    return before && before.text === cell.text && JSON.stringify(before) === JSON.stringify(cell) ? before : cell;
  });
  return next.length === earlier.length && next.every((cell, index) => cell === earlier[index]) ? earlier : next;
}

function linkWebUrl(token: Tokens.Link, mailLinks: boolean): string | null {
  const mailAddress =
    mailLinks && /mailto:/iu.test(token.raw) && !isMaskedLinkTarget(token.href) ? mailLinkAddress(token.href) : null;
  return mailAddress ?? safeBrowserUrl(token.href);
}

const PARTIAL_LINK_TAIL = /(?<![\p{L}\p{N}\\!\]])\[([^[\]\n]*)(?:\](?:\([^()\n]*)?)?$/u;
const PARTIAL_FENCE_LINE = /(?:^|\n) {0,3}`{1,2}$/u;

function withoutPartialLinkTail(tokens: Token[]): Token[] {
  const last = tokens.at(-1);
  if (!last || (!last.raw.includes("[") && !last.raw.includes("]") && !last.raw.endsWith("`"))) return tokens;
  const raw = tokens.map((token) => token.raw).join("");
  const masked = tokens.map(maskProtectedMarkdownToken).join("");
  const fence = PARTIAL_FENCE_LINE.exec(masked);
  if (fence) return lexInlineTokens(raw.slice(0, fence.index));
  const link = PARTIAL_LINK_TAIL.exec(masked);
  if (!link) return tokens;
  const labelStart = link.index + 1;
  const label = raw.slice(labelStart, labelStart + (link[1]?.length ?? 0));
  return lexInlineTokens(`${raw.slice(0, link.index)}${label}`);
}

function MarkdownInline(props: {
  tokens: Token[];
  content: MarkdownContentProps;
  streaming?: boolean | undefined;
  streamingTailAfter?: number | undefined;
}) {
  const { t } = useText();
  const tokens = createMemo(() => {
    const repaired = repairEscapedLocalFileLinkTokens(
      props.tokens,
      props.content.math === false ? markdownWithoutMath : markdown,
    );
    return props.streaming ? withoutPartialLinkTail(repaired) : repaired;
  });
  const tailAfter = createTailOffsets(tokens, () => props.streamingTailAfter);
  const streaming = createMemo(() => props.streaming === true);
  const mailLinks = createMemo(() => props.content.mailLinks === true);
  const renderedTokens = createMemo(() => {
    const values = tokens();
    const markerTokenIndexes = streaming() ? incompleteEmphasisMarkerTokenIndexes(values) : new Set<number>();
    return values.map((token, index) => ({
      token,
      streaming: markerTokenIndexes.has(index),
      semanticTag: index > 0 && textTokenEndsWithTagMarker(values[index - 1]) ? semanticChatTag(token) : null,
      precedesSemanticTag: textTokenEndsWithTagMarker(token) && semanticChatTag(values[index + 1]) !== null,
      linkUrl: tokenIs(token, "link") ? linkWebUrl(token, mailLinks()) : null,
    }));
  });
  // Keep the fading words mounted as a single plain-text token grows.
  const plain = () => {
    const entries = renderedTokens();
    const entry = entries.length === 1 ? entries[0] : undefined;
    return entry && tokenIs(entry.token, "text") && !entry.token.tokens
      ? { body: entry.token.text, streaming: entry.streaming }
      : undefined;
  };
  const formatted = () => (
    <For each={renderedTokens()}>
      {(item, index) => {
        const token = item.token;
        const after = () => tailAfter()[index()];
        switch (token.type) {
          case "strong":
            if (!tokenIs(token, "strong")) return token.raw;
            return (
              <strong>
                <MarkdownInline
                  tokens={token.tokens}
                  content={props.content}
                  streamingTailAfter={tailInside(token, token.tokens, after())}
                />
              </strong>
            );
          case "em":
            if (!tokenIs(token, "em")) return token.raw;
            return (
              <em>
                <MarkdownInline
                  tokens={token.tokens}
                  content={props.content}
                  streamingTailAfter={tailInside(token, token.tokens, after())}
                />
              </em>
            );
          case "del":
            if (!tokenIs(token, "del")) return token.raw;
            return (
              <del>
                <MarkdownInline
                  tokens={token.tokens}
                  content={props.content}
                  streamingTailAfter={tailInside(token, token.tokens, after())}
                />
              </del>
            );
          case "codespan": {
            if (!tokenIs(token, "codespan")) return token.raw;
            const span = fileChipPage(token.text);
            const chip = createMemo(() => {
              const file = mentionedFileTarget(span.name, props.content.fileDirectory);
              const open =
                file?.kind === "shared"
                  ? props.content.onOpenSharedFile
                  : file?.kind === "workspace"
                    ? props.content.onOpenWorkspaceFile
                    : undefined;
              return file && open ? { file, open } : undefined;
            });
            return (
              <Show when={chip()} keyed fallback={<code dir="ltr">{token.text}</code>}>
                {({ file, open }) => (
                  <MentionedFileChip
                    file={file}
                    page={span.page}
                    label={token.text}
                    onOpen={(path) => open(path, file.asWritten)}
                    check={() => props.content.checkFileChip}
                    peek={() => props.content.previewFileChip}
                  />
                )}
              </Show>
            );
          }
          case "br":
            return <br />;
          case "inlineMath":
            if (!tokenIs(token, "inlineMath")) return token.raw;
            return <MathFormula tex={token.text} raw={token.raw} display={token.display} />;
          case "link": {
            if (!tokenIs(token, "link")) return token.raw;
            const termId = chatTermId(token.href);
            if (termId !== null)
              return (
                <TermChip
                  id={termId}
                  renderDefinition={(markdown) => (
                    <MarkdownMessageText
                      {...props.content}
                      body={markdown}
                      citations={undefined}
                      showCitationFooter={false}
                      excerpt={false}
                    />
                  )}
                >
                  <MarkdownInline
                    tokens={token.tokens}
                    content={{
                      ...props.content,
                      onOpenImage: undefined,
                      onOpenSharedFile: undefined,
                      onOpenWorkspaceFile: undefined,
                    }}
                    streamingTailAfter={tailInside(token, token.tokens, after())}
                  />
                </TermChip>
              );
            if (item.semanticTag) {
              return <RichText body={item.semanticTag} content={props.content} streamingTailAfter={after()} />;
            }
            const dashboardPageId = dashboardPageLinkId(token.href);
            if (dashboardPageId !== null) {
              return (
                <ReferenceChip
                  kind="dashboard"
                  name={markdownInlinePlainText(token.tokens) || token.text}
                  class="message-reference-chip"
                  icon={<LayoutDashboard />}
                  onClick={
                    props.content.onOpenTag ? () => props.content.onOpenTag?.("dashboard", dashboardPageId) : undefined
                  }
                />
              );
            }
            const action = dashboardPageActionId(token.href);
            if (action !== null) {
              const label = markdownInlinePlainText(token.tokens) || token.text;
              const state = () => props.content.actionState?.(action);
              const pressed = () => (props.content.actionState ? (state() === "chosen" ? "true" : "false") : undefined);
              return (
                <Show
                  when={props.content.onAction}
                  fallback={<RichText body={token.text} content={props.content} streamingTailAfter={after()} />}
                >
                  <Button
                    class="markdown-action"
                    variant={token.title === PRIMARY_ACTION_TITLE ? "default" : "outline"}
                    size="xs"
                    type="button"
                    aria-pressed={pressed()}
                    data-action-state={state()}
                    onClick={() => props.content.onAction?.(action, label)}
                  >
                    {label}
                  </Button>
                </Show>
              );
            }
            const url = item.linkUrl;
            const webLink = (address: string) => (
              <MessageLink
                url={address}
                title={token.title || linkTitle(token.text, address)}
                isolate={linkTitle(token.text, token.href) === undefined}
                favicon={props.content.linkFavicons !== false && props.content.remoteContent === true}
                onOpenLink={props.content.onOpenLink}
              >
                {token.text === token.href ? (
                  token.text
                ) : (
                  <MarkdownInline
                    tokens={token.tokens}
                    content={{
                      ...props.content,
                      onOpenImage: undefined,
                      onOpenSharedFile: undefined,
                      onOpenWorkspaceFile: undefined,
                    }}
                    streamingTailAfter={tailInside(token, token.tokens, after())}
                  />
                )}
              </MessageLink>
            );
            const chatLink = parseChatLinkUrl(token.href);
            if (chatLink)
              return (
                <Show
                  when={props.content.chatLinkAgent?.(chatLink)}
                  fallback={
                    url ? (
                      webLink(url)
                    ) : (
                      <RichText body={token.text} content={props.content} streamingTailAfter={after()} />
                    )
                  }
                >
                  {(agent) => (
                    <ReferenceChip
                      kind={chatLink.threadId === null ? "agent" : "thread"}
                      name={
                        token.text === token.href ? agent().name : markdownInlinePlainText(token.tokens) || token.text
                      }
                      class="message-reference-chip message-agent-tag"
                      icon={<AgentAvatar agent={agent()} />}
                      onClick={() => props.content.onOpenLink(token.href)}
                    />
                  )}
                </Show>
              );
            if (url) return webLink(url);
            const written = writtenLinkTarget(token);
            const linked = withoutLinkFragment(written);
            const linkedAsWritten = linked === written ? undefined : written;
            const { shared, workspace } = linkFileTargets(linked);
            const label = markdownInlinePlainText(token.tokens) || token.text;
            const link = () => {
              const openShared = props.content.onOpenSharedFile;
              const openWorkspace = props.content.onOpenWorkspaceFile;
              if (shared && openShared)
                return (
                  <LocalFileLink
                    path={shared}
                    label={label}
                    kind="shared"
                    onOpen={(path) => openShared(path, linkedAsWritten)}
                  />
                );
              if (workspace && openWorkspace)
                return (
                  <LocalFileLink
                    path={workspace}
                    label={label}
                    kind="workspace"
                    onOpen={(path) => openWorkspace(path, linkedAsWritten)}
                  />
                );
              return <RichText body={token.text} content={props.content} streamingTailAfter={after()} />;
            };
            return <>{link()}</>;
          }
          case "image": {
            if (!tokenIs(token, "image")) return token.raw;
            const url = safeBrowserUrl(token.href);
            if (!url) {
              const { shared: sharedPath, workspace: workspacePath } = linkFileTargets(writtenLinkTarget(token));
              if (sharedPath && props.content.onOpenSharedFile)
                return (
                  <LocalFileLink
                    path={sharedPath}
                    label={token.text}
                    kind="shared"
                    onOpen={props.content.onOpenSharedFile}
                  />
                );
              if (workspacePath && props.content.onOpenWorkspaceFile)
                return (
                  <LocalFileLink
                    path={workspacePath}
                    label={token.text}
                    kind="workspace"
                    onOpen={props.content.onOpenWorkspaceFile}
                  />
                );
              return <RichText body={token.text || token.raw} content={props.content} streamingTailAfter={after()} />;
            }
            return (
              <Show
                when={props.content.imagesAsLinks}
                fallback={
                  <RemoteMarkdownImage
                    url={url}
                    alt={token.text}
                    title={token.title ?? undefined}
                    onOpenImage={props.content.onOpenImage}
                    remoteContent={props.content.remoteContent}
                  />
                }
              >
                <MessageLink
                  url={url}
                  title={url}
                  favicon={props.content.linkFavicons !== false && props.content.remoteContent === true}
                  onOpenLink={props.content.onOpenLink}
                >
                  {token.text || t("chat.image.view")}
                </MessageLink>
              </Show>
            );
          }
          case "html":
            return <>{props.content.lineBreakTags && isLineBreakTag(token) ? <br /> : token.raw}</>;
          case "escape": {
            if (!tokenIs(token, "escape")) return token.raw;
            return <RichText body={token.text} content={props.content} streamingTailAfter={after()} />;
          }
          case "text": {
            if (!tokenIs(token, "text")) return token.raw;
            return token.tokens ? (
              <MarkdownInline
                tokens={token.tokens}
                content={props.content}
                streaming={item.streaming}
                streamingTailAfter={tailInside(token, token.tokens, after())}
              />
            ) : (
              <RichText
                body={item.precedesSemanticTag ? token.text.slice(0, -1) : token.text}
                content={props.content}
                streaming={item.streaming}
                streamingTailAfter={after()}
              />
            );
          }
          case "attachmentTag": {
            if (!tokenIs(token, "attachmentTag")) return token.raw;
            const body = () =>
              props.content.attachments?.some((attachment) => attachment.id === token.attachmentId)
                ? token.raw
                : token.text;
            return <RichText body={body()} content={props.content} streamingTailAfter={after()} />;
          }
          case "checkbox":
            return null;
          default:
            return <RichText body={token.raw} content={props.content} streamingTailAfter={after()} />;
        }
      }}
    </For>
  );
  return (
    <Show when={plain()} fallback={formatted()}>
      {(text) => (
        <RichText
          body={text().body}
          content={props.content}
          streaming={text().streaming}
          streamingTailAfter={tailAfter()[0]}
        />
      )}
    </Show>
  );
}

function tokensDirection(tokens: readonly Token[]): "ltr" | "rtl" | undefined {
  for (const token of tokens) {
    const direction = tokenDirection(token);
    if (direction) return direction;
  }
  return undefined;
}

function tokenDirection(token: Token): "ltr" | "rtl" | undefined {
  if (!isProseToken(token)) return undefined;
  if ((tokenIs(token, "paragraph") || tokenIs(token, "heading") || tokenIs(token, "text")) && token.tokens) {
    const override = blockDirectionOverride(proseText(token.tokens));
    if (override) return override;
  }
  if (tokenIs(token, "list")) return tokensDirection(token.items);
  if (tokenIs(token, "table")) return cellsDirection([...token.header, ...token.rows.flat()]);
  if ("tokens" in token && token.tokens) return tokensDirection(token.tokens);
  return "text" in token && typeof token.text === "string" ? textDirection(token.text) : undefined;
}

function isProseToken(token: Token): boolean {
  switch (token.type) {
    case "code":
    case "codespan":
    case "blockMath":
    case "inlineMath":
    case "html":
    case "image":
    case "checkbox":
      return false;
  }
  return !(tokenIs(token, "link") && linkTitle(token.text, token.href) === undefined);
}

function proseText(tokens: readonly Token[]): string {
  return tokens
    .map((token) => {
      if (token.type === "br") return "\n";
      if (!isProseToken(token)) return " ";
      if ("tokens" in token && token.tokens) return proseText(token.tokens);
      return "text" in token && typeof token.text === "string" ? token.text : " ";
    })
    .join("");
}

function blocksProseText(tokens: readonly Token[]): string {
  return tokens
    .filter((token) => tokenIs(token, "paragraph") || tokenIs(token, "text"))
    .map((token) => ("tokens" in token && token.tokens ? proseText(token.tokens) : token.raw))
    .join("\n");
}

function proseDirection(tokens: readonly Token[]): "rtl" | "auto" {
  return blockDirectionOverride(proseText(tokens)) ?? "auto";
}

function cellDirectionOverride(cell: Tokens.TableCell): "rtl" | undefined {
  return blockDirectionOverride(proseText(cell.tokens));
}

function cellsDirection(cells: readonly Tokens.TableCell[]): "ltr" | "rtl" | undefined {
  for (const cell of cells) {
    const direction = cellDirectionOverride(cell) ?? tokensDirection(cell.tokens);
    if (direction) return direction;
  }
  return undefined;
}

function textTokenEndsWithTagMarker(token: Token | undefined): boolean {
  return token !== undefined && tokenIs(token, "text") && !token.tokens && token.text.endsWith("@");
}

function semanticChatTag(token: Token | undefined): string | null {
  if (!token || !tokenIs(token, "link")) return null;
  const target = /^(agent|skill|mcp|quote|tab|thread)(?:\+uri)?:([^\r\n]+)$/u.exec(token.href);
  return target?.[2] ? `@${token.raw}` : null;
}

function RemoteMarkdownImage(props: {
  url: string;
  alt: string;
  title: string | undefined;
  onOpenImage: ((image: HTMLImageElement) => void) | undefined;
  remoteContent: boolean | undefined;
}) {
  const { t } = useText();
  const [loaded, setLoaded] = createSignal(false);
  return (
    <Show
      when={props.remoteContent !== true && !loaded()}
      fallback={<MarkdownImage url={props.url} alt={props.alt} title={props.title} onOpenImage={props.onOpenImage} />}
    >
      <span class="message-remote-picture">
        <ImageIcon class="message-remote-picture-icon" aria-hidden="true" />
        <span class="message-remote-picture-text">
          <strong class="message-remote-picture-name">{markdownImageName(props.alt, props.url)}</strong>
          <span class="message-remote-picture-note">
            {t("chat.remoteContent.pictureNotLoaded", { host: new URL(props.url).host })}
          </span>
        </span>
        <Button variant="outline" size="sm" type="button" onClick={() => setLoaded(true)}>
          {t("chat.remoteContent.loadPicture")}
        </Button>
      </span>
    </Show>
  );
}

function MarkdownImage(props: {
  url: string;
  alt: string;
  title: string | undefined;
  onOpenImage: ((image: HTMLImageElement) => void) | undefined;
}) {
  const { t } = useText();
  const [failedUrl, setFailedUrl] = createSignal<string>();
  const loadingUrl = () => (failedUrl() === props.url ? undefined : props.url);
  return (
    <Show
      when={loadingUrl()}
      keyed
      fallback={
        <span class="message-markdown-image-unavailable">
          {t("chat.image.unavailableNamed", { name: markdownImageName(props.alt, props.url) })}
        </span>
      }
    >
      {(url) => {
        const image = () => (
          <img
            class="message-markdown-image"
            src={url}
            alt={props.alt}
            title={props.title}
            loading="lazy"
            decoding="async"
            referrerpolicy="no-referrer"
            onError={() => setFailedUrl(url)}
          />
        );
        return (
          <Show when={props.onOpenImage} fallback={image()}>
            {(onOpenImage) => (
              <Button
                variant="ghost"
                type="button"
                class="message-markdown-image-button"
                aria-label={t("chat.image.preview", { name: markdownImageName(props.alt, url) })}
                data-cuelume-tap="open"
                onClick={(event) => {
                  const picture = event.currentTarget.querySelector("img");
                  if (picture) onOpenImage()(picture);
                }}
              >
                {image()}
              </Button>
            )}
          </Show>
        );
      }}
    </Show>
  );
}

function RichText(props: {
  body: string;
  content: MarkdownContentProps;
  streaming?: boolean | undefined;
  streamingTailAfter?: number | undefined;
}) {
  return (
    <RichMessageText
      {...props.content}
      body={props.streaming ? hideIncompleteEmphasisMarker(props.body) : props.body}
      showCitationFooter={false}
      streamingTailAfter={props.streamingTailAfter}
    />
  );
}

function hideIncompleteEmphasisMarker(body: string): string {
  const characters = [...body];
  const markers = incompleteEmphasisMarkers(characters);
  for (const marker of markers.reverse()) characters.splice(marker.index, marker.length);
  return characters.join("");
}

function incompleteEmphasisMarkerTokenIndexes(tokens: Token[]): Set<number> {
  const characters: string[] = [];
  const owners: number[] = [];
  for (const [tokenIndex, token] of tokens.entries()) {
    for (const character of [...token.raw]) {
      characters.push(character);
      owners.push(token.type === "text" ? tokenIndex : -1);
    }
  }
  const markers = incompleteEmphasisMarkers(
    characters,
    (start, end) => owners[start] !== -1 && owners[start] === owners[end - 1],
  );
  return new Set(
    markers
      .map((marker) => owners[marker.index])
      .filter((owner): owner is number => owner !== undefined && owner !== -1),
  );
}

function incompleteEmphasisMarkers(
  characters: string[],
  eligible: (start: number, end: number) => boolean = () => true,
): Array<{ index: number; length: number }> {
  const markers: Array<{ index: number; length: number }> = [];
  for (let index = 0; index < characters.length; ) {
    const delimiter = characters[index];
    if (delimiter !== "*" && delimiter !== "_") {
      index += 1;
      continue;
    }
    let runEnd = index + 1;
    while (characters[runEnd] === delimiter) runEnd += 1;
    const previous = characters[index - 1];
    const next = characters[runEnd];
    if (eligible(index, runEnd) && canOpenEmphasisDelimiter(delimiter, previous, next)) {
      markers.push({ index, length: runEnd - index });
    }
    index = runEnd;
  }
  return markers;
}

function canOpenEmphasisDelimiter(delimiter: "*" | "_", previous: string | undefined, next: string | undefined) {
  if (next === undefined) {
    return previous === undefined || isMarkdownWhitespace(previous) || isMarkdownPunctuation(previous);
  }
  return (
    isLeftFlankingMarkdownDelimiter(previous, next) &&
    (delimiter === "*" ||
      !isRightFlankingMarkdownDelimiter(previous, next) ||
      (previous !== undefined && isMarkdownPunctuation(previous)))
  );
}

function isLeftFlankingMarkdownDelimiter(previous: string | undefined, next: string | undefined): boolean {
  return (
    next !== undefined &&
    !isMarkdownWhitespace(next) &&
    (!isMarkdownPunctuation(next) ||
      previous === undefined ||
      isMarkdownWhitespace(previous) ||
      isMarkdownPunctuation(previous))
  );
}

function isRightFlankingMarkdownDelimiter(previous: string | undefined, next: string | undefined): boolean {
  return (
    previous !== undefined &&
    !isMarkdownWhitespace(previous) &&
    (!isMarkdownPunctuation(previous) ||
      next === undefined ||
      isMarkdownWhitespace(next) ||
      isMarkdownPunctuation(next))
  );
}

function isMarkdownWhitespace(value: string): boolean {
  return /\s/u.test(value);
}

function isMarkdownPunctuation(value: string): boolean {
  return /[\p{P}\p{S}]/u.test(value);
}

function lastRenderableTokenIndex(tokens: Token[]): number {
  for (let index = tokens.length - 1; index >= 0; index -= 1) {
    if (tokens[index]?.type !== "space" && tokens[index]?.type !== "def") return index;
  }
  return -1;
}

function activeStreamingBlockTokenIndex(tokens: Token[]): number {
  const index = lastRenderableTokenIndex(tokens);
  if (index === -1 || index !== tokens.length - 1) return -1;
  const token = tokens[index];
  if (!token || (tokenIs(token, "heading") && token.raw.includes("\n"))) return -1;
  return index;
}

function activeStreamingTableCellIndex(token: Tokens.Table): number {
  const row = token.rows.at(-1);
  if (!row || /\n[\t ]*$/u.test(token.raw)) return -1;
  const sourceRow = token.raw.split("\n").at(-1)?.trimEnd();
  if (!sourceRow) return -1;

  const finalCharacterIndex = sourceRow.length - 1;
  if (sourceRow[finalCharacterIndex] === "|" && !isEscapedMarkdownCharacter(sourceRow, finalCharacterIndex)) {
    return -1;
  }

  let sourceIndex = sourceRow.search(/\S/u);
  if (sourceIndex === -1) return -1;
  if (sourceRow[sourceIndex] === "|") sourceIndex += 1;

  let cellIndex = 0;
  for (; sourceIndex < sourceRow.length; sourceIndex += 1) {
    if (sourceRow[sourceIndex] === "|" && !isEscapedMarkdownCharacter(sourceRow, sourceIndex)) cellIndex += 1;
  }
  return cellIndex < row.length ? cellIndex : -1;
}

function holdsTable(tokens: readonly Token[]): boolean {
  return tokens.some(
    (token) =>
      tokenIs(token, "table") ||
      (tokenIs(token, "blockquote") && holdsTable(token.tokens)) ||
      (tokenIs(token, "list") && token.items.some((item) => holdsTable(item.tokens))),
  );
}

function holdsTableAttribute(tokens: readonly Token[]): "" | undefined {
  return holdsTable(tokens) ? "" : undefined;
}

function containerClosesFinalNestedTable(token: Tokens.Blockquote | Tokens.List): boolean {
  if (!/\n[\t ]*$/u.test(token.raw)) return false;
  return finalNestedBlockToken(token) === "table";
}

function finalNestedBlockToken(token: Tokens.Blockquote | Tokens.List): Token["type"] | undefined {
  if (tokenIs(token, "list")) {
    const item = token.items.at(-1);
    if (!item) return token.type;
    return finalNestedTokenType(item.tokens);
  }
  return finalNestedTokenType(token.tokens);
}

function finalNestedTokenType(tokens: Token[]): Token["type"] | undefined {
  const index = lastRenderableTokenIndex(tokens);
  const token = tokens[index];
  if (!token) return undefined;
  if (tokenIs(token, "blockquote") || tokenIs(token, "list")) return finalNestedBlockToken(token);
  return token.type;
}

function isEscapedMarkdownCharacter(value: string, index: number): boolean {
  let slashCount = 0;
  for (let slashIndex = index - 1; slashIndex >= 0 && value[slashIndex] === "\\"; slashIndex -= 1) {
    slashCount += 1;
  }
  return slashCount % 2 === 1;
}

export function markdownPlainText(body: string): string {
  return markdownInlinePlainText(lexInlineTokens(body));
}

function markdownInlinePlainText(tokens: Token[]): string {
  return tokens
    .map((token) => {
      if (tokenIs(token, "strong")) return markdownInlinePlainText(token.tokens);
      if (tokenIs(token, "em")) return markdownInlinePlainText(token.tokens);
      if (tokenIs(token, "del")) return markdownInlinePlainText(token.tokens);
      if (tokenIs(token, "link")) return markdownInlinePlainText(token.tokens);
      if (tokenIs(token, "text")) return token.tokens ? markdownInlinePlainText(token.tokens) : token.text;
      if (tokenIs(token, "codespan") || tokenIs(token, "escape") || tokenIs(token, "image")) return token.text;
      if (tokenIs(token, "inlineMath")) return token.raw;
      if (tokenIs(token, "attachmentTag")) return token.text;
      if (token.type === "br") return "\n";
      return token.raw;
    })
    .join("");
}

function LocalFileLink(props: {
  path: string;
  label: string;
  kind: "shared" | "workspace";
  onOpen: (path: string) => void;
}) {
  const { t } = useText();
  const folder = props.kind === "workspace" && /[/\\]$/u.test(props.path);
  const name = fileReferenceName(folder ? props.path.replace(/[/\\]+$/u, "") : props.path);
  const label = () => {
    if (props.kind === "shared") return t("chat.file.openShared", { name });
    return folder ? t("chat.file.openWorkspaceFolder", { name }) : t("chat.file.openWorkspace", { name });
  };
  return (
    <Button
      variant="ghost"
      type="button"
      class="message-file-reference"
      data-file-tone={attachmentReferenceTone(name)}
      aria-label={label()}
      title={props.path}
      data-cuelume-tap="open"
      onClick={() => props.onOpen(props.path)}
    >
      <AttachmentReferenceVisual name={name} />
      <InlineFileNameText name={props.label || name} />
    </Button>
  );
}

function sharedFileTarget(value: string): string | null {
  const path = value.trim();
  if (!path || /[\0\r\n]/u.test(path) || isMaskedLinkTarget(path)) return null;
  const normalized = path.replaceAll("\\", "/");
  return normalized.startsWith("~/OpenBot/Shared/") ||
    normalized.startsWith("OpenBot/Shared/") ||
    normalized.includes("/OpenBot/Shared/")
    ? path
    : null;
}

function repairEscapedLocalFileLinkTokens(tokens: Token[], parser: Marked): Token[] {
  const raw = tokens.map((token) => token.raw).join("");
  if (!raw.includes("\\(<") && !SPACED_LOCAL_FILE_LINK_START.test(raw)) return tokens;
  const result: Token[] = [];
  let candidates: Token[] = [];
  const openHtmlElements: string[] = [];
  const flushCandidates = () => {
    if (candidates.length === 0) return;
    const source = candidates.map((token) => token.raw).join("");
    const maskedSource = candidates.map(maskProtectedMarkdownToken).join("");
    const repaired = normalizeEscapedLocalFileLinkCandidate(source, maskedSource);
    result.push(...(repaired === source ? candidates : lexInlineTokens(repaired, parser)));
    candidates = [];
  };
  for (const token of tokens) {
    if (token.type === "html") {
      flushCandidates();
      result.push(token);
      updateOpenHtmlElements(openHtmlElements, token.raw);
      continue;
    }
    if (openHtmlElements.length > 0) {
      flushCandidates();
      result.push(token);
      continue;
    }
    candidates.push(token);
  }
  flushCandidates();
  return result;
}

function maskProtectedMarkdownToken(token: Token): string {
  if (token.type === "html" || tokenIs(token, "codespan") || tokenIs(token, "inlineMath")) {
    return " ".repeat(token.raw.length);
  }
  const children =
    tokenIs(token, "strong") ||
    tokenIs(token, "em") ||
    tokenIs(token, "del") ||
    tokenIs(token, "link") ||
    tokenIs(token, "text")
      ? token.tokens
      : undefined;
  if (!children?.length) return token.raw;

  let masked = token.raw;
  let searchStart = 0;
  for (const child of children) {
    const childStart = token.raw.indexOf(child.raw, searchStart);
    if (childStart < 0) continue;
    const protectedChild = maskProtectedMarkdownToken(child);
    masked = `${masked.slice(0, childStart)}${protectedChild}${masked.slice(childStart + child.raw.length)}`;
    searchStart = childStart + child.raw.length;
  }
  return masked;
}

function updateOpenHtmlElements(elements: string[], raw: string): void {
  if (/^\s*<(?:!--|!|\?)/u.test(raw)) return;
  for (const match of raw.matchAll(/<\s*(\/?)\s*([A-Za-z][\w:-]*)\b[^>]*>/gu)) {
    const name = (match[2] ?? "").toLowerCase();
    if (!name) continue;
    if (match[1]) {
      const openingIndex = elements.lastIndexOf(name);
      if (openingIndex >= 0) elements.splice(openingIndex);
      continue;
    }
    if (!match[0].endsWith("/>") && !VOID_HTML_ELEMENTS.has(name)) elements.push(name);
  }
}

const SPACED_LOCAL_FILE_LINK_START = /\]\((?:~[/\\]|[/\\]|[A-Za-z]:[/\\])[^()<>"\r\n]*\s/u;

function normalizeEscapedLocalFileLinkCandidate(value: string, maskedValue = value): string {
  const pattern =
    /(?<!!)(\[[^\]\r\n]+\])\\\(<([^<>\r\n]+)>(\\?\))|(!?\[[^\]\r\n]+\])\(((?:~[/\\]|[/\\]|[A-Za-z]:[/\\])[^()<>"\r\n]*\s[^()<>"\r\n]*)\)/gu;
  let result = "";
  let cursor = 0;
  for (const match of maskedValue.matchAll(pattern)) {
    const start = match.index;
    const spaced = match[4] !== undefined;
    const labelLength = (spaced ? match[4] : match[1])?.length ?? 0;
    const targetLength = (spaced ? match[5] : match[2])?.length ?? 0;
    const targetStart = start + labelLength + (spaced ? 1 : 3);
    const target = value.slice(targetStart, targetStart + targetLength);
    if (!localFileTarget(target)) continue;
    const label = value.slice(start, start + labelLength);
    result += `${value.slice(cursor, start)}${label}(<${target}>)`;
    cursor = start + match[0].length;
  }
  return cursor === 0 ? value : result + value.slice(cursor);
}

function localFileTarget(value: string): string | null {
  const path = value.trim();
  if (path.startsWith("//")) return null;
  const workspace = workspaceFileTarget(path);
  if (!workspace) return null;
  const shared = sharedFileTarget(path);
  if (shared) return shared;
  return /^(?:~[/\\]|[/\\]|[A-Za-z]:[/\\])/u.test(path) || isFileReference(path) ? workspace : null;
}

function fileUrlPath(value: string): string | null {
  const match = /^file:\/\/(?:localhost)?(\/.*)$/iu.exec(value.trim());
  if (!match?.[1]) return null;
  return /^\/[A-Za-z]:\//u.test(match[1]) ? match[1].slice(1) : match[1];
}

function sandboxFilePath(value: string): string | null {
  const path = /^sandbox:((?:[/\\]?[A-Za-z]:[/\\]|\/).*)$/iu.exec(value.trim())?.[1];
  if (!path || /^[/\\]{2}|[\0\r\n]/u.test(decodedFileUrlPath(path))) return null;
  return /^[/\\][A-Za-z]:[/\\]/u.test(path) ? path.slice(1) : path;
}

function decodedFileUrlPath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function workspaceFileTarget(value: string): string | null {
  const path = value.trim();
  if (!path || /[\0\r\n]/u.test(path) || path.startsWith("#") || isMaskedLinkTarget(path)) return null;
  if (/^[A-Za-z]:[/\\]/u.test(path)) return path;
  if (/^[A-Za-z][A-Za-z\d+.-]*:/u.test(path)) return null;
  return path;
}

function replyFileDirectories(tokens: Token[]) {
  if (!tokens.some((token) => /[/\\] *`/u.test(token.raw))) return;
  const directories = new Map<number, FileDirectoryContext>();
  let start = 0;
  for (let end = 0; end <= tokens.length; end += 1) {
    const token = tokens[end];
    if (token && token.type !== "code" && token.type !== "table") continue;
    const directory = messageFileDirectory(tokens.slice(start, end));
    if (directory) {
      for (let index = start; index < end; index += 1) directories.set(index, directory);
    }
    start = end + 1;
  }
  return directories;
}

function messageFileDirectory(tokens: Token[]): FileDirectoryContext | null {
  if (!tokens.some((token) => /[/\\] *`/u.test(token.raw))) return null;
  const contexts = new Map<string, FileDirectoryContext>();
  void markdown.walkTokens(tokens, (token) => {
    if (!tokenIs(token, "codespan") || !/[/\\]$/u.test(token.text)) return;
    const path = token.text.trim();
    const shared = sharedFileTarget(`${path}file`);
    const workspace = workspaceFileTarget(`${path}file`);
    if (shared) contexts.set(path, { path, kind: "shared" });
    else if (workspace) contexts.set(path, { path, kind: "workspace" });
  });
  return contexts.size === 1 ? (contexts.values().next().value ?? null) : null;
}

const ABSOLUTE_PATH = /^(?:~[/\\]|[/\\]|[A-Za-z]:[/\\])/u;

function absoluteFilePath(path: string): boolean {
  if (!ABSOLUTE_PATH.test(path) || /^[/\\]{2}/u.test(path) || /[\0\r\n]/u.test(path)) return false;
  if (!/^[^.].*\.[\p{L}\p{N}_-]*\p{L}[\p{L}\p{N}_-]*$/u.test(fileReferenceName(path))) return false;
  if (!/\s/u.test(path)) return true;
  return !/\s-+\p{L}/u.test(path) && !/[/\\]s?bin[/\\]/u.test(path.split(/\s/u)[0] ?? "");
}

function mentionedFileTarget(
  value: string,
  directory: FileDirectoryContext | null,
): (FileDirectoryContext & { asWritten?: string }) | null {
  const path = value.trim();
  if (isMaskedLinkTarget(path) || (!isFileReference(path) && !absoluteFilePath(path))) return null;
  const shared = sharedFileTarget(path);
  if (shared) return { path: shared, kind: "shared" };
  if (ABSOLUTE_PATH.test(path)) {
    const workspace = workspaceFileTarget(path);
    return workspace ? { path: workspace, kind: "workspace" } : null;
  }
  if (!directory) return { path, kind: "workspace" };
  const separator = directory.path.includes("\\") && !directory.path.includes("/") ? "\\" : "/";
  return {
    path: `${directory.path.replace(/[/\\]+$/u, "")}${separator}${path}`,
    kind: directory.kind,
    asWritten: path,
  };
}

const PDF_PAGE_PATTERN = /^(.+\.pdf)#page=(\d{1,6})$/iu;
const PDF_FILE_PATTERN = /\.pdf$/iu;

/**
 * A PDF name with a page, such as `notes.pdf#page=3`, names the file and the page that its peek
 * shows. Other text names page 1.
 */
function fileChipPage(value: string): { name: string; page: number } {
  const match = PDF_PAGE_PATTERN.exec(value.trim());
  const page = Number(match?.[2]);
  return match?.[1] && page >= 1 ? { name: match[1], page } : { name: value, page: 1 };
}

/**
 * A file that a code span names: a chip when the file resolves, else plain code. A streaming message
 * passes `null` as the check and asks nothing. A PDF chip that the check resolved shows a page peek
 * on hover when a reader is given.
 */
function MentionedFileChip(props: {
  file: FileDirectoryContext;
  page: number;
  label: string;
  onOpen: (path: string) => void;
  check: () => MarkdownContentProps["checkFileChip"];
  peek: () => MarkdownContentProps["previewFileChip"];
}) {
  const [resolves, setResolves] = createSignal(props.check() === undefined);
  createEffect(
    () => props.check(),
    (check) => {
      if (check === undefined) {
        setResolves(true);
        return;
      }
      if (check === null) {
        setResolves(false);
        return;
      }
      // A new check function for the same file keeps the shown state until it answers, so a row that
      // renders again does not flicker. The caller memoizes the answers.
      let current = true;
      void check(props.file).then(
        (answer) => {
          if (current) setResolves(answer);
        },
        () => undefined,
      );
      return () => {
        current = false;
      };
    },
  );
  const chip = () => (
    <LocalFileLink path={props.file.path} label={props.label} kind={props.file.kind} onOpen={props.onOpen} />
  );
  // Without a check, a chip can name a missing file, so it gets no peek.
  const reader = () => (props.check() && PDF_FILE_PATTERN.test(props.file.path) ? props.peek() : undefined);
  return (
    <Show when={resolves()} fallback={<code dir="ltr">{props.label}</code>}>
      <Show when={reader()} fallback={chip()}>
        {(read) => (
          <FilePagePeek
            name={fileReferenceName(props.file.path)}
            load={(signal) => read()(props.file, props.page, signal)}
          >
            {chip()}
          </FilePagePeek>
        )}
      </Show>
    </Show>
  );
}

const IMAGE_FILE_PATTERN = /\.(?:avif|gif|jpe?g|png|svg|webp)$/iu;
const IMAGE_FILE_LIMIT = INPUT_LIMITS.attachments;

export type MessageImageFile = FileDirectoryContext;

export function messageImageFiles(body: string): MessageImageFile[] {
  if (!body.includes("`") && !body.includes("[")) return [];
  const files = new Map<string, MessageImageFile>();
  const tokens = lexBlockTokens(body, replyMarkdown, true);
  const directories = replyFileDirectories(tokens);
  for (const [index, block] of tokens.entries()) {
    if (block.type === "table" || block.type === "code") continue;
    const directory = directories?.get(index) ?? null;
    const add = (token: Token) => {
      const file = tokenIs(token, "codespan")
        ? mentionedFileTarget(token.text, directory)
        : tokenIs(token, "link") || tokenIs(token, "image")
          ? linkFileTarget(writtenLinkTarget(token))
          : null;
      if (file && IMAGE_FILE_PATTERN.test(fileReferenceName(file.path)))
        files.set(`${file.kind}:${file.path}`, { path: file.path, kind: file.kind });
    };
    void markdown.walkTokens([block], (token) => {
      add(token);
      if (tokenIs(token, "paragraph") || tokenIs(token, "heading") || tokenIs(token, "text"))
        for (const repaired of repairEscapedLocalFileLinkTokens(token.tokens ?? [], replyMarkdown)) add(repaired);
    });
  }
  return [...files.values()].slice(0, IMAGE_FILE_LIMIT);
}

const MARKDOWN_ESCAPABLE = /[!-/:-@[-`{-~]/u;
const WINDOWS_ABSOLUTE_PATH = /^(?:[A-Za-z]:[/\\]|\\\\)/u;

function writtenLinkTarget(token: { raw: string; href: string }): string {
  const { raw, href } = token;
  for (const match of raw.matchAll(/\]\(\s*<?/gu)) {
    const start = match.index + match[0].length;
    let index = start;
    let parsed = 0;
    while (parsed < href.length && index < raw.length) {
      const escaped = raw[index] === "\\" && MARKDOWN_ESCAPABLE.test(raw[index + 1] ?? "");
      if ((escaped ? raw[index + 1] : raw[index]) !== href[parsed]) break;
      index += escaped ? 2 : 1;
      parsed += 1;
    }
    const written = raw.slice(start, index);
    if (parsed !== href.length || !WINDOWS_ABSOLUTE_PATH.test(written)) continue;
    return written.slice(2).includes("\\\\") ? href : written;
  }
  return href;
}

function withoutLinkFragment(href: string): string {
  const fragment = href.indexOf("#");
  if (fragment <= 0 || /[./\\]/u.test(href.slice(fragment + 1))) return href;
  return href.slice(0, fragment);
}

function linkFileTargets(href: string): { shared: string | null; workspace: string | null } {
  const localPath = /^\s*sandbox:/iu.test(href) ? sandboxFilePath(href) : (fileUrlPath(href) ?? href);
  if (localPath === null) return { shared: null, workspace: null };
  return {
    shared: sharedFileTarget(decodedFileUrlPath(localPath)),
    workspace: workspaceFileTarget(localPath),
  };
}

function linkFileTarget(href: string): FileDirectoryContext | null {
  if (safeBrowserUrl(href)) return null;
  const { shared, workspace } = linkFileTargets(href);
  if (shared) return { path: shared, kind: "shared" };
  return workspace ? { path: workspace, kind: "workspace" } : null;
}
