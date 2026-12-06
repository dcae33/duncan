import {
  renderInline,
  renderKnowledgeIndexPage,
  renderKnowledgePage,
  renderKnowledgeSearchPage,
  statusPill,
  type KnowledgeContext,
  type KnowledgeIndexView,
  type KnowledgePageView,
} from "../dashboard/knowledge-view";

/** The knowledge views, rendered from plain view models. Fictional content only. */

const CONTEXT: KnowledgeContext = {
  project: "demo",
  projectTitle: "demo",
  knowledgeDir: "domains/it/projects/demo/knowledge",
};

const INDEX: KnowledgeIndexView = {
  ...CONTEXT,
  exists: true,
  intro: "A fictional service used by the knowledge tests.",
  stack: "TypeScript API, document store.",
  topics: [
    { topic: "roles", title: "Roles and permissions", answer: "One effective administrator role.", verified: "2026-10-01", status: "fresh", indexed: true, hasPage: true },
    { topic: "stack", title: "Stack and environments", answer: "Node over a document store.", verified: null, status: "untracked", indexed: true, hasPage: true },
    { topic: "billing", title: "Billing", answer: "Monthly invoices.", verified: null, status: "unknown", indexed: true, hasPage: false },
    { topic: "extra", title: "Extra", answer: "", verified: "2026-09-01", status: "stale", indexed: false, hasPage: true },
  ],
};

const SECTIONS = [
  { heading: "Current truth", lines: ["- An organisation has exactly one effective administrator role.", "- Members **never** approve records."] },
  { heading: "Where in code", lines: ["- demo/demo-api `src/roles.ts` ROLE_TABLE"] },
  {
    heading: "Why",
    lines: [
      "- [Single role decision](../decisions/2026-09-01-single-role.md)",
      "- [Stack page](stack.md#hosting)",
      "- [Vendor docs](https://example.com/docs)",
      "- [Do not follow](javascript:alert(1))",
    ],
  },
  { heading: "Common confusions", lines: ["- The member value orgRole is _dormant_.", "", "<script>alert('x')</script>"] },
  { heading: "Changes", lines: [] },
];

function pageView(overrides: Partial<KnowledgePageView> = {}): KnowledgePageView {
  return {
    ...CONTEXT,
    topic: "roles",
    title: "Roles and permissions",
    aliases: ["org admin", "orgRole"],
    stamps: [{ repository: "demo/demo-api", date: "2026-10-01", commit: "abc1234def5678" }],
    status: "fresh",
    stale: [],
    sections: SECTIONS,
    ...overrides,
  };
}

/** The visible text of an HTML fragment, tags dropped and whitespace collapsed. */
const text = (html: string): string => html.replace(/<style>[\s\S]*?<\/style>/, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("the knowledge index view", () => {
  const html = renderKnowledgeIndexPage(INDEX);

  it("renders the back link, heading, paragraph, Stack line and search form", () => {
    expect(html).toContain('<a href="/demo.html">← demo</a>');
    expect(html).toContain("<h1>demo knowledge base</h1>");
    expect(html).toContain("<title>demo knowledge base</title>");
    expect(html).toContain("A fictional service used by the knowledge tests.");
    expect(text(html)).toContain("Stack: TypeScript API, document store.");
    expect(html).toContain('action="/knowledge/demo"');
    expect(html).toContain('<label for="knowledge-q">Search the knowledge base</label>');
    expect(html).toContain('<input type="search" id="knowledge-q" name="q" value="">');
    expect(html).toContain('<button type="submit">Search</button>');
  });

  it("lists every topic in order with its answer, verified date and status pill", () => {
    expect(html).toContain("<th>Topic</th><th>Answer</th><th>Verified</th><th>Status</th>");
    const rows = html.split("<tr>").slice(2).map(text);
    expect(rows[0]).toContain("Roles and permissions One effective administrator role. 2026-10-01 Fresh");
    expect(rows[1]).toContain("Stack and environments Node over a document store. Unverified Untracked");
    expect(rows[2]).toContain("Billing No page Monthly invoices. Unverified");
    expect(rows[3]).toContain("Extra Not in index");
    expect(rows[3]).toContain("Stale");
    expect(html).toContain('<a href="/knowledge/demo/roles">Roles and permissions</a>');
    expect(html).not.toContain('href="/knowledge/demo/billing"');
  });

  it("shows the empty state for a project without a knowledge base", () => {
    const empty = renderKnowledgeIndexPage({ ...INDEX, exists: false, topics: [] });
    expect(empty).toContain("<h1>demo knowledge base</h1>");
    expect(empty).toContain("This project has no knowledge base yet. The steward's maintain mode builds one.");
    expect(empty).not.toContain("<form");
  });

  it("carries the status in words on every pill", () => {
    expect(statusPill("fresh")).toBe('<span class="pill done">Fresh</span>');
    expect(statusPill("stale")).toBe('<span class="pill block">Stale</span>');
    expect(statusPill("untracked")).toBe('<span class="pill pend">Untracked</span>');
    expect(statusPill("unverifiable")).toBe('<span class="pill pend">Unverifiable</span>');
    expect(statusPill("unknown")).toBe('<span class="pill pend">Freshness unknown</span>');
  });

  it("is self-contained: no external requests", () => {
    expect(html).not.toMatch(/<(script|link|img)\b/);
    expect(html).not.toMatch(/https?:\/\//);
  });
});

describe("the knowledge page view", () => {
  it("renders the back link, title, aliases, stamps and the five sections in order", () => {
    const html = renderKnowledgePage(pageView());
    expect(html).toContain("<title>Roles and permissions · demo</title>");
    expect(html).toContain('<a href="/knowledge/demo">← knowledge base</a>');
    expect(html).toContain("Roles and permissions");
    expect(html).toContain("Also called: org admin, orgRole");
    expect(text(html)).toContain("Verified demo/demo-api 2026-10-01 at abc1234");
    const headings = [...html.matchAll(/<h2>([^<]+)<\/h2>/g)].map((match) => match[1]);
    expect(headings).toEqual(["Current truth", "Where in code", "Why", "Common confusions", "Changes"]);
    expect(html).toContain("<strong>never</strong>");
    expect(html).toContain("<code>src/roles.ts</code>");
    expect(html).toContain("<em>dormant</em>");
    expect(html).toContain("Nothing recorded yet.");
  });

  it("resolves links: a sibling page to its console route, a decision to its repo path, a web link as given, another scheme to text", () => {
    const html = renderKnowledgePage(pageView());
    expect(html).toContain('<a href="/knowledge/demo/stack">Stack page</a>');
    expect(html).toContain("Single role decision <span class=\"muted\">(<code>domains/it/projects/demo/decisions/2026-09-01-single-role.md</code>)</span>");
    expect(html).toContain('<a href="https://example.com/docs">Vendor docs</a>');
    expect(html).not.toContain("javascript:");
    expect(html).toContain("Do not follow");
  });

  it("renders a script tag inside a page as text", () => {
    const html = renderKnowledgePage(pageView({ title: "Roles <script>alert(1)</script>" }));
    expect(html).not.toMatch(/<script>/);
    expect(html).toContain("&lt;script&gt;alert('x')&lt;/script&gt;");
    expect(html).toContain("Roles &lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("shows a stale card naming each commit and its files, with a count of the rest", () => {
    const html = renderKnowledgePage(
      pageView({
        status: "stale",
        stale: [
          {
            repository: "demo/demo-api",
            commits: [{ sha: "0123456789abcdef", date: "2026-10-05", subject: "Drop the member role", files: ["src/roles.ts"] }],
            commitCount: 3,
          },
        ],
      }),
    );
    expect(html).toContain('<span class="pill block">Stale</span> Changed since verification:');
    expect(html).toContain("<code>0123456</code>");
    expect(html).toContain("2026-10-05");
    expect(html).toContain("Drop the member role");
    expect(html).toContain("<code>src/roles.ts</code>");
    expect(html).toContain("2 more commits not listed.");
  });

  it("shows no stale card on a fresh page", () => {
    const html = renderKnowledgePage(pageView());
    expect(html).not.toContain("Changed since verification");
    expect(html).toContain('<span class="pill done">Fresh</span>');
  });

  it("says Unverified when the page carries no stamp", () => {
    expect(renderKnowledgePage(pageView({ stamps: [], aliases: [] }))).not.toContain("Also called");
    expect(renderKnowledgePage(pageView({ stamps: [] }))).toContain('<p class="muted">Unverified</p>');
  });
});

describe("the knowledge search view", () => {
  it("prefills the form and renders one card per hit with its lines and sections", () => {
    const html = renderKnowledgeSearchPage({
      ...CONTEXT,
      query: "org admin",
      hits: [
        {
          project: "demo",
          topic: "roles",
          title: "Roles and permissions",
          page: "domains/it/projects/demo/knowledge/roles.md",
          verified: "2026-10-01",
          score: 10000,
          lines: [{ section: "Common confusions", text: "Administers the organisation names one role." }],
        },
      ],
    });
    expect(html).toContain('<a href="/knowledge/demo">← knowledge base</a>');
    expect(html).toContain("<h1>Search demo knowledge base</h1>");
    expect(html).toContain('action="/knowledge/demo"');
    expect(html).toContain('name="q" value="org admin"');
    expect(html).toContain('<h3><a href="/knowledge/demo/roles">Roles and permissions</a></h3>');
    expect(html).toContain("Verified 2026-10-01");
    expect(html).toContain('<span class="muted">Common confusions:</span> Administers the organisation names one role.');
  });

  it("shows the ask-the-steward empty state, escaping the query", () => {
    const html = renderKnowledgeSearchPage({ ...CONTEXT, query: "<b>coffee</b>", hits: [] });
    expect(html).toContain('No page answers "&lt;b&gt;coffee&lt;/b&gt;". Ask the steward: it will answer from code and record a gap.');
    expect(html).toContain('value="&lt;b&gt;coffee&lt;/b&gt;"');
  });
});

describe("inline markdown", () => {
  it("escapes everything it does not mark up", () => {
    expect(renderInline('a < b & "c"', CONTEXT)).toBe("a &lt; b &amp; &quot;c&quot;");
    expect(renderInline('[x](a"onclick=b)', CONTEXT)).toBe('<a href="a&quot;onclick=b">x</a>');
    expect(renderInline("[x](data:text/html,hi)", CONTEXT)).toBe("x");
  });

  it("does not link a protocol-relative target, which would leave the box", () => {
    expect(renderInline("[x](//evil.example/page)", CONTEXT)).toBe("x");
    expect(renderInline("[x](/\\evil.example/page)", CONTEXT)).toBe("x");
    expect(renderInline("[x](/roles.html)", CONTEXT)).toBe('<a href="/roles.html">x</a>');
  });
});
