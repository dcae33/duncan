import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readChanges, type Change } from "../utils/repository-change";
import { parseGiven, checkGiven } from "../what-changed/input";
import { notDrawnReason, renderChangePage } from "../what-changed/page";

const roots: string[] = [];
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

function git(folder: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: folder,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  });
}

// Assembled so the personal data scan does not read a fixture as a key.
const PEM_OPEN = ["-----", "BEGIN"].join("");

const numbered = (count: number, prefix: string) => Array.from({ length: count }, (_, at) => `${prefix} ${at + 1}`).join("\n") + "\n";

async function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "what-changed-page-")));
  roots.push(root);
  const folder = join(root, "app");
  mkdirSync(join(folder, "src", "__tests__"), { recursive: true });
  git(folder, "init", "-q", "-b", "main");
  writeFileSync(join(folder, "src", "a.ts"), numbered(30, "const base ="));
  writeFileSync(join(folder, "README.md"), "# App\n");
  writeFileSync(join(folder, "package-lock.json"), '{\n  "a": 1\n}\n');
  writeFileSync(join(folder, "logo.bin"), Buffer.from([0, 1, 2]));
  git(folder, "add", "-A");
  git(folder, "commit", "-q", "-m", "base");
  const from = git(folder, "rev-parse", "HEAD").trim();
  const edited = numbered(30, "const base =").split("\n");
  for (const at of [2, 3, 4, 5, 20]) edited[at] = `const changed = ${at};`;
  writeFileSync(join(folder, "src", "a.ts"), edited.join("\n"));
  writeFileSync(join(folder, "src", "__tests__", "a.test.ts"), "it('works', () => {});\n");
  writeFileSync(join(folder, "README.md"), "# App\n\nMore words.\n");
  writeFileSync(join(folder, "package-lock.json"), '{\n  "a": 2,\n  "b": 3\n}\n');
  writeFileSync(join(folder, "logo.bin"), Buffer.from([0, 9, 9, 9]));
  writeFileSync(join(folder, ".env"), "SECRET=hunter2\n");
  writeFileSync(join(folder, "server.pem"), `${PEM_OPEN} PRIVATE KEY-----\nTOPSECRETKEYBODY\n`);
  writeFileSync(join(folder, "id-in-disguise.txt"), `${PEM_OPEN} RSA PRIVATE KEY-----\nDISGUISEDBODY\n`);
  writeFileSync(join(folder, 'we"ird.ts'), "const html = '<script>alert(1)</script>';\n");
  const changes = await readChanges([{ folder, from }], root);
  const given = (stops?: unknown) => {
    const parsed = parseGiven({
      project: "app",
      name: "page",
      title: "The app shows more",
      lead: "A lead.",
      repositories: [{ folder, from }],
      stops: stops ?? [
        { title: "The core", before: "Old.", now: "New.", code: [{ file: "src/a.ts", from: 3, to: 6, leftOut: "A single line further down.", notes: [{ line: 4, say: "Note on `four`." }] }] },
        { title: "The odd one", before: "None.", now: "A file.", code: [{ file: 'we"ird.ts', from: 1, to: 1 }, { file: "package-lock.json", from: 1, to: 3 }] },
      ],
    });
    if ("problems" in parsed) throw new Error(parsed.problems.join("; "));
    expect(checkGiven(parsed.given, changes, [])).toEqual([]);
    return parsed.given;
  };
  return { folder, from, changes, given };
}

describe("renderChangePage", () => {
  it("states git's own counts for the page and for each file", async () => {
    const { folder, from, changes, given } = await fixture();
    const html = renderChangePage(given(), changes);
    git(folder, "add", "-N", ".");
    const numstat = git(folder, "diff", "--numstat", "-z", from).split("\0").filter(Boolean).map((entry) => entry.split("\t"));
    const files = numstat.length;
    const added = numstat.reduce((sum, [number]) => sum + (Number(number) || 0), 0);
    const removed = numstat.reduce((sum, [, number]) => sum + (Number(number) || 0), 0);
    expect(html).toContain(`${files} files changed \u00b7 +${added} \u2212${removed}`);
    for (const [number, other, path] of numstat) {
      const escaped = path.replace(/"/g, "&quot;");
      const summary = new RegExp(`<b>${escaped.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</b><span class="mc"><ins>\\+${Number(number) || 0}</ins> <del>\u2212${Number(other) || 0}</del>`);
      expect(html).toMatch(summary);
    }
  });

  it("puts the outcome first, then the map, the stops and every file", async () => {
    const { changes, given } = await fixture();
    const html = renderChangePage(given(), changes);
    const order = ['<h1>', "Stops", "Where the change is", 'class="stop" id="s1"', 'class="stop" id="s2"', "Every file, in full"].map((part) => html.indexOf(part));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
    expect(html.indexOf("Code<span>")).toBeLessThan(html.indexOf("Tests<span>"));
    expect(html).toMatch(/<details class="mg" open><summary>Code/);
    expect(html).toMatch(/<details class="mg" open><summary>Tests/);
    expect(html).toMatch(/<details class="mg"><summary>Docs/);
    expect(html).toMatch(/<details class="mg"><summary>The rest/);
    expect(html).toContain("<h1>The app shows more</h1>");
    expect(html).toMatch(/class="mf" href="#f0-\d+"><span class="mn"><b>a\.ts<\/b>[^]*?<em>1<\/em>/);
  });

  it("says how many changed lines of the file a piece leaves out, and links to the file", async () => {
    const { changes, given } = await fixture();
    const file = changes[0].files.find((candidate) => candidate.path === "src/a.ts")!;
    expect(file.added + file.removed).toBe(10);
    const html = renderChangePage(given(), changes);
    expect(html).toContain("<b>2 changed lines not shown.</b> A single line further down.");
    expect(html).toContain("Every changed line of this file is shown.");
    expect(html).toMatch(/<a class="all" href="#f0-\d+">Whole file<\/a>/);
    expect(html).toContain("<i>Note on <code>four</code>.</i>");
  });

  it("lists lock, binary, environment and key files with their counts and never draws them", async () => {
    const { changes, given } = await fixture();
    const html = renderChangePage(given(), changes);
    expect(html).toContain("lock file, not drawn");
    expect(html).toContain("binary file, not drawn");
    expect(html).toContain("environment file, never shown, not drawn");
    expect(html).toContain("private key, never shown, not drawn");
    expect(html).toContain("Not drawn: lock file.");
    expect(html).not.toContain("hunter2");
    expect(html).not.toContain("TOPSECRETKEYBODY");
    expect(html).not.toContain("DISGUISEDBODY");
    expect(html).not.toContain('"a": 2');
    expect(html).toContain("<b>Not shown.</b> This is a lock file.");
  });

  it("draws a file with more than two thousand changed lines as a count only", async () => {
    const { changes } = await fixture();
    const file = { ...changes[0].files[0], path: "src/big.ts", added: 2001, removed: 0, lines: [] };
    expect(notDrawnReason(file)).toBe("more than 2000 changed lines");
    expect(notDrawnReason({ ...file, path: "dist/app.js", added: 1 })).toBe("generated or minified file");
    expect(notDrawnReason({ ...file, path: "a.min.js", added: 1 })).toBe("generated or minified file");
    expect(notDrawnReason({ ...file, path: "src/a.ts", added: 1 })).toBeNull();
  });

  it("shows text from the change as text and loads nothing from outside", async () => {
    const { changes, given } = await fixture();
    const html = renderChangePage(given(), changes);
    expect(html).not.toContain("<script>alert(1)");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toMatch(/\sstyle="/);
    expect(html).toContain("we&quot;ird.ts");
    expect(html).not.toContain('we"ird');
    expect(html).toMatch(/<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'sha256-[^']+'; script-src 'sha256-[^']+'; base-uri 'none'; form-action 'none'">/);
  });

  it("allows its own script by hash and leaves it out when asked", async () => {
    const { changes, given } = await fixture();
    const html = renderChangePage(given(), changes);
    const script = /<script>([^]*?)<\/script>/.exec(html)![1];
    const hash = createHash("sha256").update(script).digest("base64");
    expect(html).toContain(`script-src 'sha256-${hash}'`);
    expect(renderChangePage(given(), changes, { script: "" })).toContain("script-src 'none'");
  });

  it("holds the parts the script and the reader need, with their labels", async () => {
    const { changes, given } = await fixture();
    const html = renderChangePage(given(), changes);
    expect(html).toContain('<nav aria-label="Stops">');
    expect(html).toContain('<a href="#s1" title="The core">1</a>');
    expect(html).toContain('<p aria-live="polite"></p>');
    expect(html).toContain("Use J and K to step through");
    expect(html).toContain('const storageKey = "what-changed:app:page"');
    expect(html).toContain("(event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return");
    expect(html).toContain('aria-current');
    expect(html).toContain("prefers-reduced-motion");
    expect(html).toMatch(/@media \(max-width:640px\)/);
    expect(html).toContain('<details class="full" id="f0-');
  });
});
