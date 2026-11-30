import { Bubble, BubbleContent } from "@openbot/ui";
import type { AgentMessage } from "@openbot/ui/data";
import { MessageBody } from "@openbot/ui/features/conversation/MessageRendering";
import type { JSX } from "@solidjs/web";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

// Fork #166: term chips, with the antidiagonal example from Owl and chips near every edge of the window.

const ANTIDIAGONAL = String.raw`An **antidiagonal matrix** is a square matrix where every entry is $0$ except for the entries on the diagonal running from the **bottom-left to the top-right** (the opposite of a normal diagonal matrix).

- **Formal rule:** An $n \times n$ matrix $M = (m_{i,j})$ is antidiagonal if $m_{i,j} = 0$ whenever $i + j \neq n + 1$.
- **Quick $3 \times 3$ example:**

$$\begin{pmatrix} 0 & 0 & \color{cyan}{5} \\ 0 & \color{cyan}{2} & 0 \\ \color{cyan}{7} & 0 & 0 \end{pmatrix}$$`;

const DEFINITIONS = `\`\`\`term antidiagonal-matrix
${ANTIDIAGONAL}
\`\`\`

\`\`\`term eigenvalue
An **eigenvalue** $\\lambda$ of a square matrix $A$ is a number with $Av = \\lambda v$ for some vector $v \\neq 0$.
\`\`\``;

const REPLY = `Swapping the two coordinates of a vector is an [antidiagonal matrix](term:antidiagonal-matrix). Its [eigenvalues](term:eigenvalue) are $1$ and $-1$.

- In a list: an [antidiagonal matrix](term:antidiagonal-matrix) next to an [eigenvalue](term:eigenvalue).

> In a quote: the [eigenvalue](term:eigenvalue) of a reflection.

| Shape | Term |
|---|---|
| $2 \\times 2$ | [antidiagonal matrix](term:antidiagonal-matrix) |

See [the docs](https://openbot.run/docs), \`inline code\` and [no definition](term:missing).

${DEFINITIONS}`;

function reply(id: string, body: string): AgentMessage {
  return { id, author: "agent", body, time: "10:00", attachments: [] };
}

function TermReply(props: { id: string; body: string; width?: string; style?: JSX.CSSProperties }) {
  return (
    <div data-story-cell={props.id} style={props.style}>
      <Bubble align="start" variant="muted" data-author="assistant" style={{ width: props.width ?? "460px" }}>
        <BubbleContent>
          <MessageBody
            message={reply(props.id, props.body)}
            agents={[]}
            onSelectAgent={fn()}
            onOpenLink={fn()}
            onPreview={fn()}
            onAttachmentAction={fn()}
          />
        </BubbleContent>
      </Bubble>
    </div>
  );
}

const meta = {
  title: "Conversation/TermChips",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const Antidiagonal: Story = {
  render: () => (
    <div style={{ padding: "32px" }}>
      <TermReply id="antidiagonal" body={REPLY} width="520px" />
    </div>
  ),
};

const EDGE_BODY = (name: string) =>
  `${name}: an [antidiagonal matrix](term:antidiagonal-matrix) and an [eigenvalue](term:eigenvalue).\n\n${DEFINITIONS}`;

export const Edges: Story = {
  render: () => (
    <div style={{ position: "fixed", inset: "0" }}>
      <TermReply
        id="top-left"
        body={EDGE_BODY("Top left")}
        width="300px"
        style={{ position: "absolute", top: "0", left: "0" }}
      />
      <TermReply
        id="top-right"
        body={EDGE_BODY("Top right")}
        width="300px"
        style={{ position: "absolute", top: "0", right: "0" }}
      />
      <TermReply
        id="bottom-left"
        body={EDGE_BODY("Bottom left")}
        width="300px"
        style={{ position: "absolute", bottom: "0", left: "0" }}
      />
      <TermReply
        id="bottom-right"
        body={EDGE_BODY("Bottom right")}
        width="300px"
        style={{ position: "absolute", bottom: "0", right: "0" }}
      />
      <div
        data-story-cell="scroller"
        style={{
          position: "absolute",
          top: "50%",
          left: "50%",
          width: "360px",
          height: "160px",
          overflow: "auto",
          transform: "translate(-50%, -50%)",
        }}
      >
        <TermReply id="scrolled" body={REPLY} width="340px" />
      </div>
    </div>
  ),
};
