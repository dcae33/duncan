import { createHash } from "node:crypto";
import { agentText, hideKnown, sessionPageHeaders, sessionPagePolicy, textBox, textLine } from "../dashboard/session-text";

/** Whatever a session writes can be read and can do nothing in the page. */

const HOSTILE = [
  '<script>alert("x")</script>',
  '<img src="x" onerror="alert(1)">',
  '<form action="https://evil.example.com/take"><input name="pass"><button>Go</button></form>',
  '<iframe src="https://evil.example.com"></iframe>',
  '<div onclick="alert(1)">click</div>',
  "<style>body { display: none }</style>",
];

/** The elements and attributes this module puts around a session's text; any other in what it draws would be a session's own. */
const OWN_ELEMENTS = new Set(["div", "p", "br", "h3", "h4", "h5", "h6", "ul", "ol", "li", "table", "thead", "tbody", "tr", "th", "td", "pre", "code", "strong", "blockquote", "hr", "span", "a"]);
const OWN_ATTRIBUTES = new Set(["class", "href", "target", "rel"]);

/** Every element and attribute in the markup, each as the browser would read it. */
function markupOf(drawn: string): { elements: string[]; attributes: string[] } {
  const elements: string[] = [];
  const attributes: string[] = [];
  for (const tag of drawn.matchAll(/<\/?([A-Za-z][A-Za-z0-9-]*)([^>]*)>/g)) {
    elements.push(tag[1].toLowerCase());
    for (const attribute of tag[2].matchAll(/([^\s=/"']+)\s*=/g)) attributes.push(attribute[1].toLowerCase());
  }
  return { elements, attributes };
}

/** Whether the markup holds only this module's own elements and attributes. */
function actsNot(drawn: string): boolean {
  const { elements, attributes } = markupOf(drawn);
  return elements.every((element) => OWN_ELEMENTS.has(element)) && attributes.every((attribute) => OWN_ATTRIBUTES.has(attribute)) && !/href="(?!https?:)/i.test(drawn);
}

const drawnIn: Record<string, (text: string) => string> = {
  "an answer": (text) => agentText(text),
  "an answer's heading": (text) => agentText(`## ${text}`),
  "an answer's list": (text) => agentText(`- ${text}\n- two`),
  "an answer's table": (text) => agentText(`| a | b |\n| --- | --- |\n| ${text} | x |`),
  "an answer's code": (text) => agentText("```\n" + text + "\n```"),
  "an answer's quote": (text) => agentText(`> ${text}`),
  "an answer's link words": (text) => agentText(`[${text}](https://example.com/)`),
  "a tool's answer": (text) => textBox(text),
  "a step's input": (text) => textBox(JSON.stringify({ command: text }, null, 2)),
  "a file's name": (text) => textLine(text),
};

describe("what a session wrote is shown as text", () => {
  for (const [place, draw] of Object.entries(drawnIn)) {
    for (const hostile of HOSTILE) {
      it(`in ${place}: ${hostile.slice(0, 24)}`, () => {
        const drawn = draw(hostile);
        expect(actsNot(drawn)).toBe(true);
        expect(drawn).toContain("&lt;");
      });
    }
  }

  it("would be caught by this check if it were drawn raw", () => {
    for (const hostile of HOSTILE) expect(actsNot(`<div class="said">${hostile}</div>`)).toBe(false);
  });

  it("shows the characters as they are", () => {
    expect(textLine('<img src="x" onerror="alert(1)">.md')).toBe('<span class="text-line">&lt;img src=&quot;x&quot; onerror=&quot;alert(1)&quot;&gt;.md</span>');
    expect(textBox("<script>\n  x\n</script>")).toBe('<pre class="text-box">&lt;script&gt;\n  x\n&lt;/script&gt;</pre>');
  });

  it("never reads a tool's answer or an input for marks", () => {
    expect(textBox("# Heading\n- item\n**strong** [a](https://example.com/)")).toBe('<pre class="text-box"># Heading\n- item\n**strong** [a](https://example.com/)</pre>');
  });
});

describe("the marks of what the agent says", () => {
  it("draws headings, a level below the page's own", () => {
    expect(agentText("# One\n## Two\n###### Six")).toBe('<div class="said"><h3>One</h3><h4>Two</h4><h6>Six</h6></div>');
  });

  it("draws paragraphs, keeping a line's breaks", () => {
    expect(agentText("First line\nsecond line\n\nNext.")).toBe('<div class="said"><p>First line<br>second line</p><p>Next.</p></div>');
  });

  it("draws lists, bulleted and numbered", () => {
    expect(agentText("- a\n* b\n+ c")).toBe('<div class="said"><ul><li>a</li><li>b</li><li>c</li></ul></div>');
    expect(agentText("1. a\n2) b")).toBe('<div class="said"><ol><li>a</li><li>b</li></ol></div>');
  });

  it("draws a table in its own box that scrolls", () => {
    expect(agentText("| Name | Size |\n|:---|---:|\n| a.md | 3 |\n| `b` | 4 |")).toBe(
      '<div class="said"><div class="scroll"><table><thead><tr><th>Name</th><th>Size</th></tr></thead><tbody><tr><td>a.md</td><td>3</td></tr><tr><td><code>b</code></td><td>4</td></tr></tbody></table></div></div>',
    );
  });

  it("draws code, fenced, with its language word left out and nothing in it read", () => {
    expect(agentText("```ts\nconst a = 1 < 2;\n# not a heading\n```")).toBe('<div class="said"><pre class="code"><code>const a = 1 &lt; 2;\n# not a heading</code></pre></div>');
    expect(agentText("Run `npm test` now.")).toBe('<div class="said"><p>Run <code>npm test</code> now.</p></div>');
  });

  it("draws a quote, a rule and strong words", () => {
    expect(agentText("> said\n\n---\n\n**Note** this")).toBe('<div class="said"><blockquote>said</blockquote><hr><p><strong>Note</strong> this</p></div>');
  });

  it("keeps as text what it does not know", () => {
    expect(agentText("_under_ ~~struck~~ <b>bold</b>")).toBe('<div class="said"><p>_under_ ~~struck~~ &lt;b&gt;bold&lt;/b&gt;</p></div>');
    expect(agentText("```\nnever closed")).toBe('<div class="said"><pre class="code"><code>never closed</code></pre></div>');
  });
});

describe("links", () => {
  it("shows a plain web address as a link that opens apart, hands the other site nothing and says where it leads", () => {
    expect(agentText("See [the docs](https://example.com/a?b=1&c=2).")).toBe(
      '<div class="said"><p>See <a href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">the docs</a> <span class="leads-to">(https://example.com/a?b=1&amp;c=2)</span>.</p></div>',
    );
    expect(agentText("[local](http://127.0.0.1:7317/)")).toContain('href="http://127.0.0.1:7317/"');
  });

  it("keeps any other kind of address as text", () => {
    for (const address of ["javascript:alert(1)", "JAVASCRIPT:alert(1)", "data:text/html,<script>x</script>", "/api/session-stop", "file:///etc/passwd", "mailto:a@example.com", "//evil.example.com", 'https://example.com/"onmouseover="x', "vbscript:x"]) {
      const drawn = agentText(`[words](${address})`);
      expect(drawn).not.toMatch(/<a\b|href=/);
      expect(actsNot(drawn)).toBe(true);
    }
  });

  it("draws no link from an address written bare", () => {
    expect(agentText("https://example.com/")).toBe('<div class="said"><p>https://example.com/</p></div>');
  });
});

describe("credentials the host knows", () => {
  const secret = "invented-credential-of-the-test";
  const hidden = [secret];

  it("are hidden in an answer, a tool's answer, an input, a file's name and a link", () => {
    expect(agentText(`The key is ${secret}.`, hidden)).not.toContain(secret);
    expect(agentText(`[a](https://example.com/?k=${secret})`, hidden)).not.toContain(secret);
    expect(agentText("```\n" + secret + "\n```", hidden)).not.toContain(secret);
    expect(textBox(`export KEY=${secret}`, hidden)).toBe('<pre class="text-box">export KEY=[credential]</pre>');
    expect(textBox(JSON.stringify({ command: `echo "${secret}"` }), hidden)).not.toContain(secret);
    expect(textLine(`/tmp/${secret}.txt`, hidden)).toBe('<span class="text-line">/tmp/[credential].txt</span>');
  });

  it("are hidden where a JSON string spells them differently, and nothing is hidden for an empty one", () => {
    const quoted = 'a"b\\c';
    expect(hideKnown(JSON.stringify({ key: quoted }), [quoted])).toBe('{"key":"[credential]"}');
    expect(hideKnown("plain", [""])).toBe("plain");
  });
});

describe("the policy a page of sessions is sent with", () => {
  const style = "body { color: red; }";

  it("allows only what the host serves, sends only to the host, holds nothing from elsewhere and is shown in no other page", () => {
    const hash = createHash("sha256").update(style).digest("base64");
    expect(sessionPagePolicy(style)).toBe(
      `default-src 'none'; script-src 'self'; style-src 'sha256-${hash}'; connect-src 'self'; img-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`,
    );
    expect(sessionPagePolicy(style)).not.toMatch(/unsafe|\*|https?:/);
  });

  it("is sent in the headers with the rest", () => {
    expect(sessionPageHeaders(style)).toMatchObject({
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": sessionPagePolicy(style),
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
    });
  });
});

describe("a sign that cannot be seen", () => {
  const RIGHT_TO_LEFT = "\u202e";

  it("is shown by its number, so a command reads as it runs", () => {
    for (const drawn of [textBox, textLine, agentText]) {
      const shown = drawn(`rm ${RIGHT_TO_LEFT}gnp.x\u2066a\u200bb\u0007\u3164`);
      expect(shown).toContain("rm \u27e8U+202E\u27e9gnp.x\u27e8U+2066\u27e9a\u27e8U+200B\u27e9b\u27e8U+0007\u27e9\u27e8U+3164\u27e9");
      expect(shown).not.toMatch(/[\u202a-\u202e\u2066-\u2069\u200b\u0007\u3164]/);
    }
  });

  it("is a lone carriage return too, which a page would draw as a new line", () => {
    expect(textBox("one\rtwo\r\nthree")).toContain("one\u27e8U+000D\u27e9two\nthree");
  });

  it("is hidden no secret by: the credential is taken out first", () => {
    expect(textBox(`the se\u00adcret`, ["se\u00adcret"])).not.toContain("U+00AD");
  });

  it("is the joiner too, outside an emoji", () => {
    expect(textLine("pay\u200dpal")).toContain("pay\u27e8U+200D\u27e9pal");
  });

  it("leaves lines, tabs, letters of every script and joined emoji as they are", () => {
    const text = "a\tb\nשלום é 漢字 👩‍💻 👍🏽 ❤️";
    expect(textBox(text)).toBe(`<pre class="text-box">${text}</pre>`);
  });
});
