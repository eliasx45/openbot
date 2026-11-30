import {
  type NoteBlock,
  noteBodyTags,
  noteHashtags,
  noteLineTitle,
  noteListNumbers,
  noteReferences,
  parseNoteInline,
  parseNoteMarkdown,
  plainTextNoteMarkdown,
  serializeNoteInline,
  serializeNoteMarkdown,
} from "@openbot/contracts/planner-note-markdown";
import { describe, expect, it } from "vitest";

const CANONICAL = `# Trip to Lisbon

Packing for **Friday**, *light* and ~~heavy~~ <u>under</u> \`code\` and a [link](https://example.com/a_(b\\)).

Ask @[Anna](agent:anna-bot) about @[the hotel](note:n1) #travel #2026

- passport
  - visa copy
    1. scan
    2. print

1. first
2. second

- [ ] Buy milk @task:t-1
  - [x] Oat milk #shop @task:t-2
- [ ] new to-do without a task yet
@event:e1 Dinner with Pete
@note:n2 Ideas

> a quote with **bold**

---

\`\`\`ts
const x = 1;

console.log(\`hi\`);
\`\`\`

| Item | Price |
| --- | --- |
| Tea \\| herbal | **$4** |
|  | \`a\\|b\` |

![A beach](https://img.example/beach.png)

!video[Talk](https://youtu.be/abc)

!file[report.pdf](file:///tmp/report.pdf)

!link[Example](https://example.com)

@view:v1 Today


Two empty paragraphs above. Literal \\*stars\\*, \\[brackets\\], a back\\\\slash, \\~\\~tilde\\~\\~ and \\<u> tag.

\\# not a heading

\\- not a bullet

1\\. not numbered

\\@event not an event

\\> not a quote

\\ leading space

  indented paragraph
`;

describe("planner note markdown", () => {
  it("round-trips the canonical grammar byte for byte", () => {
    const blocks = parseNoteMarkdown(CANONICAL);
    expect(serializeNoteMarkdown(blocks)).toBe(CANONICAL);
    expect(parseNoteMarkdown(serializeNoteMarkdown(blocks))).toEqual(blocks);
  });

  it("parses each block type", () => {
    const types = parseNoteMarkdown(CANONICAL).map((block) => block.type);
    for (const type of [
      "heading",
      "paragraph",
      "bullet",
      "ordered",
      "task",
      "event",
      "note",
      "quote",
      "divider",
      "code",
      "table",
      "image",
      "video",
      "file",
      "link",
      "view",
    ])
      expect(types).toContain(type);
  });

  it("binds task lines to tasks and keeps new to-dos id-less", () => {
    const tasks = parseNoteMarkdown(CANONICAL).filter((block) => block.type === "task");
    expect(tasks.map((task) => [task.id, task.done, task.indent, noteLineTitle(task.content)])).toEqual([
      ["t-1", false, 0, "Buy milk"],
      ["t-2", true, 1, "Oat milk"],
      [null, false, 0, "new to-do without a task yet"],
    ]);
  });

  it("round-trips block lists, including empty and odd text", () => {
    const blocks: NoteBlock[] = [
      { type: "paragraph", indent: 0, content: [] },
      { type: "paragraph", indent: 0, content: [{ type: "text", text: "1) looks numbered" }] },
      { type: "paragraph", indent: 0, content: [{ type: "text", text: "https://youtu.be/xyz" }] },
      { type: "paragraph", indent: 0, content: [{ type: "text", text: "| a | b |" }] },
      { type: "paragraph", indent: 0, content: [{ type: "text", text: "<https://example.com>" }] },
      { type: "paragraph", indent: 0, content: [{ type: "text", text: "@view:v1 x" }] },
      { type: "task", indent: 0, done: false, id: null, content: [] },
      { type: "task", indent: 2, done: true, id: "x", content: [{ type: "text", text: "ends with @task:fake" }] },
      { type: "bullet", indent: 0, content: [] },
      { type: "heading", level: 3, content: [] },
      { type: "quote", content: [] },
      { type: "event", id: null, content: [{ type: "text", text: "Lunch" }] },
      { type: "note", id: "n", content: [] },
      { type: "code", lang: "", text: "" },
      { type: "code", lang: "md", text: "```\ninner fence\n```" },
      {
        type: "paragraph",
        indent: 1,
        content: [
          { type: "text", text: "a~", marks: ["bold"] },
          { type: "text", text: "~b", marks: ["strike"] },
          { type: "break" },
          { type: "text", text: "x`y", marks: ["code"] },
          { type: "text", text: " linked ", href: "https://e.com/(x)" },
          { type: "text", text: "both", marks: ["bold", "italic"], href: "https://e.com" },
          { type: "mention", kind: "chat", id: "agent-1/thread-9", label: "The [chat]" },
        ],
      },
      { type: "table", rows: [[[{ type: "text", text: "only header" }]]] },
      { type: "paragraph", indent: 0, content: [] },
      { type: "paragraph", indent: 0, content: [] },
    ];
    const markdown = serializeNoteMarkdown(blocks);
    expect(parseNoteMarkdown(markdown)).toEqual(blocks);
    expect(serializeNoteMarkdown(parseNoteMarkdown(markdown))).toBe(markdown);
  });

  it("round-trips random inline runs", () => {
    const pieces = [
      "a",
      " ",
      "*",
      "**",
      "`",
      "~",
      "~~",
      "[",
      "]",
      "<u>",
      "\\",
      "|",
      "@",
      "#tag",
      "(",
      ")",
      "<br>",
      "x_y",
    ];
    const marks = [[], ["bold"], ["italic"], ["strike"], ["underline"], ["code"], ["bold", "italic"]] as const;
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let round = 0; round < 3000; round++) {
      const blocks: NoteBlock[] = [{ type: "paragraph", indent: 0, content: [] }];
      const content = [];
      for (let index = 0; index < 1 + random(6); index++) {
        let text = "";
        for (let count = 0; count < 1 + random(4); count++) text += pieces[random(pieces.length)];
        const set = marks[random(marks.length)] ?? [];
        content.push({
          type: "text" as const,
          text,
          ...(set.length ? { marks: [...set] } : {}),
          ...(random(5) === 0 ? { href: "https://x.y/(z)" } : {}),
        });
      }
      const normal = parseNoteInline(serializeNoteInline(content));
      blocks[0] = { type: "paragraph", indent: 0, content: normal };
      expect(serializeNoteInline(normal)).toBe(serializeNoteInline(content));
      expect(parseNoteMarkdown(serializeNoteMarkdown(blocks))).toEqual(blocks);
      expect(normal.map((node) => (node.type === "text" ? node.text : "")).join("")).toBe(
        content.map((node) => node.text).join(""),
      );
    }
  });

  it("takes ordinary agent Markdown", () => {
    const blocks = parseNoteMarkdown(
      "Intro line\nSecond line\n\n* one\n* two\n\n<https://example.com>\nhttps://youtu.be/q",
    );
    expect(blocks.map((block) => block.type)).toEqual(["paragraph", "paragraph", "bullet", "bullet", "link", "video"]);
  });

  it("numbers each level on its own and restarts after another block", () => {
    const blocks = parseNoteMarkdown("1. a\n  1. a1\n  2. a2\n2. b\n- x\n1. c");
    expect(noteListNumbers(blocks)).toEqual([1, 1, 2, 2, 0, 1]);
  });

  it("collects references and tags", () => {
    const blocks = parseNoteMarkdown(CANONICAL);
    expect(noteReferences(blocks)).toEqual(
      expect.arrayContaining([
        { kind: "task", id: "t-1" },
        { kind: "event", id: "e1" },
        { kind: "note", id: "n1" },
        { kind: "view", id: "v1" },
        { kind: "agent", id: "anna-bot" },
      ]),
    );
    expect(noteBodyTags(blocks)).toEqual(["travel", "2026"]);
    expect(noteHashtags("x #A #a b#c #d-e/f")).toEqual(["a", "d-e/f"]);
  });

  it("serializes a 2,000-block note quickly", () => {
    const blocks: NoteBlock[] = Array.from({ length: 2000 }, (_, index) =>
      index % 5 === 0
        ? { type: "task", indent: 0, done: false, id: `t${index}`, content: [{ type: "text", text: `Task ${index}` }] }
        : { type: "paragraph", indent: 0, content: [{ type: "text", text: `Line ${index} with **x**` }] },
    );
    const started = performance.now();
    const markdown = serializeNoteMarkdown(blocks);
    const parsed = parseNoteMarkdown(markdown);
    expect(performance.now() - started).toBeLessThan(500);
    expect(parsed).toEqual(blocks);
  });
});

describe("plain task notes from before the block editor", () => {
  it("load as text paragraphs: no line becomes a task, heading, list or mention", () => {
    const plain = "Call Anna first\r\n- [ ] not a to-do\n\n# not a heading\n@task:abc 1. *literal*";
    const blocks = parseNoteMarkdown(plainTextNoteMarkdown(plain));
    expect(blocks.map((block) => block.type)).toEqual([
      "paragraph",
      "paragraph",
      "paragraph",
      "paragraph",
      "paragraph",
    ]);
    expect(blocks.map((block) => ("content" in block ? noteLineTitle(block.content) : ""))).toEqual([
      "Call Anna first",
      "- [ ] not a to-do",
      "",
      "# not a heading",
      "@task:abc 1. *literal*",
    ]);
  });
});
