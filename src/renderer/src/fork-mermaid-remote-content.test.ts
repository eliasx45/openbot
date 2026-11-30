import { mermaidMayLoadRemoteContent } from "@openbot/contracts/chat-preview";
import { describe, expect, it } from "vitest";

const flowchart = (...lines: string[]) => ["flowchart TD", ...lines].join("\n");

describe("a Mermaid diagram held back by 'Load remote content in chats'", () => {
  it.each([
    ["import", flowchart('  A["📦 import parser reads"] --> B["export builds index"]')],
    ["image", flowchart('  A["image pipeline"] -->|resize image| B(["thumbnail"])')],
    ["icon", flowchart('  A["App icon"] --> B["icon set"]')],
    ["url", flowchart('  A["Parse the url"] --> B["URL router"]')],
    ["src, href, sprite and img", flowchart('  A["src/main.ts"] --> B["href and img tags"] --> C["sprite sheet"]')],
    ["a placeholder tag", flowchart('  A["docker pull <image>"] --> B["<img> without a source"]')],
    ["a word before brackets", flowchart('  A["image (png)"] --> B["url (string)"]')],
    [
      "a sequence diagram",
      [
        "sequenceDiagram",
        "  participant App",
        "  App->>API: import invoices",
        "  Note over App,API: HTTP: 200 with image urls",
      ].join("\n"),
    ],
    [
      "class styles with colours",
      flowchart("  A --> B", "  classDef hot fill:#4a1d1d,stroke:#f87171,color:#fff;", "  class A hot"),
    ],
    ["icon shape from a local pack", flowchart('  A@{ icon: "fa:user", form: "square", label: "User" }')],
    ["Mermaid entity codes", flowchart('  A["A #quot;quoted#quot; #35; label"] --> B')],
    ["parallelogram shapes", flowchart("  A[/Input/] --> B[\\Output\\] --> C[/Trapezoid\\]")],
  ])("draws a diagram whose label says %s", (_, source) => {
    expect(mermaidMayLoadRemoteContent(source)).toBe(false);
  });

  it.each([
    ["an image shape with a URL", flowchart('  A@{ img: "https://example.com/logo.png", label: "Build", h: 40 }')],
    ["an image shape with a local path", flowchart('  A@{ img: "logo.png", label: "Build" }')],
    ["a click href", flowchart("  A --> B", '  click A href "/docs" "Docs"')],
    ["a click with a URL", flowchart("  A --> B", '  click A "https://example.com" _blank')],
    ["a protocol-relative URL", flowchart('  A["//example.com/x.png"] --> B')],
    ["a scheme without slashes", flowchart('  A["http:example.com"] --> B')],
    ["a Windows share path", flowchart('  A["\\\\server\\share\\x.png"] --> B')],
    ["an img tag with a source", flowchart("  A[\"<img src='pic.png'>\"] --> B")],
    ["an svg image with an href", flowchart('  A["<image href=x.png />"] --> B')],
    ["a CSS url()", flowchart("  A --> B", "  style A fill:url(pic.png)")],
    ["a CSS image-set()", flowchart("  A --> B", '  classDef x background:image-set("a.png" 1x)')],
    ["a themeCSS @import", ['%%{init: {"themeCSS": "@import \'x.css\';"}}%%', "flowchart TD", "  A --> B"].join("\n")],
    ["a font face", ['%%{init: {"themeCSS": "@font-face{font-family:x}"}}%%', "flowchart TD", "  A --> B"].join("\n")],
    ["an HTML-entity URL", flowchart('  A["h&#116;tps&#58;&#47;&#47;example.com"] --> B')],
    ["a hex-entity URL", flowchart('  A["https&#x3a;&#x2F;&#x2f;example.com"] --> B')],
    ["a named-entity URL", flowchart('  A["https&colon;&sol;&sol;example.com"] --> B')],
    ["a Mermaid-entity URL", flowchart('  A["https#58;#47;#47;example.com"] --> B')],
    ["a CSS-escaped url()", flowchart("  A --> B", "  style A fill:u\\72l(pic.png)")],
    ["a CSS-escaped @import", ['%%{init: {"themeCSS": "@\\69mport \'x.css\';"}}%%', "flowchart TD", "  A"].join("\n")],
    ["a URL split by a tab", flowchart('  A["ht&#9;tps:example.com"] --> B')],
  ])("still holds back %s", (_, source) => {
    expect(mermaidMayLoadRemoteContent(source)).toBe(true);
  });
});
