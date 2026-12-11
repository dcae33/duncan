import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { colourLines, languageOf, type Piece } from "../what-changed/syntax";

const unchanged = (text: string) => ({ kind: "unchanged" as const, text });
const colour = (path: string, ...texts: string[]) => colourLines(path, texts.map(unchanged));
const kinds = (pieces: Piece[]) => pieces.filter((piece) => piece.kind !== "plain").map((piece) => `${piece.kind}:${piece.text}`);
const joined = (pieces: Piece[]) => pieces.map((piece) => piece.text).join("");

describe("colourLines", () => {
  it("colours TypeScript and JavaScript", () => {
    const [line] = colour("a.ts", 'const total = 42; // sum "x"');
    expect(kinds(line)).toEqual(["keyword:const", "number:42", 'comment:// sum "x"']);
    expect(kinds(colour("a.js", "return 'ok';")[0])).toEqual(["keyword:return", "string:'ok'"]);
  });

  it("colours JSON", () => {
    expect(kinds(colour("a.json", '  "name": "duncan", "ok": true, "n": 3')[0])).toEqual([
      'string:"name"', 'string:"duncan"', 'string:"ok"', "keyword:true", 'string:"n"', "number:3",
    ]);
  });

  it("colours HTML tags, attribute values and comments", () => {
    expect(kinds(colour("a.html", '<a href="x">hi</a> <!-- c -->')[0])).toEqual([
      "keyword:a", 'string:"x"', "keyword:a", "comment:<!-- c -->",
    ]);
  });

  it("colours CSS and SCSS", () => {
    expect(kinds(colour("a.css", "@media (max-width: 640px) { color: red !important; } /* c */")[0])).toEqual([
      "keyword:@media", "number:640px", "keyword:important", "comment:/* c */",
    ]);
    expect(kinds(colour("a.scss", "$gap: 4px; // note")[0])).toEqual(["number:4px", "comment:// note"]);
  });

  it("colours Python including triple quotes", () => {
    expect(kinds(colour("a.py", 'def run(n): return """doc""" # c')[0])).toEqual([
      "keyword:def", "keyword:return", 'string:"""doc"""', "comment:# c",
    ]);
  });

  it("colours shell, and a hash inside a word is not a comment", () => {
    expect(kinds(colour("a.sh", 'if [ -f "$a#b" ]; then # go')[0])).toEqual(["keyword:if", 'string:"$a#b"', "keyword:then", "comment:# go"]);
  });

  it("colours YAML", () => {
    expect(kinds(colour("a.yml", 'name: "x" # why')[0])).toEqual(['string:"x"', "comment:# why"]);
    expect(kinds(colour("a.yaml", "enabled: true")[0])).toEqual(["keyword:true"]);
  });

  it("colours Markdown headings, inline code and fenced code", () => {
    const lines = colour("a.md", "# Title", "use `run` now", "```ts", "const a = 1;", "```", "after");
    expect(kinds(lines[0])).toEqual(["keyword:# Title"]);
    expect(kinds(lines[1])).toEqual(["string:`run`"]);
    expect(kinds(lines[3])).toEqual(["string:const a = 1;"]);
    expect(kinds(lines[5])).toEqual([]);
  });

  it("leaves a file of another type plain, and an empty line empty", () => {
    expect(colour("notes.txt", "const a = 1;", "")).toEqual([[{ kind: "plain", text: "const a = 1;" }], []]);
    expect(languageOf("Makefile")).toBeNull();
  });

  it("keeps a comment block and a quoted text coloured to their end", () => {
    const comment = colour("a.ts", "x /* start", "middle const", "end */ const y");
    expect(kinds(comment[0])).toEqual(["comment:/* start"]);
    expect(kinds(comment[1])).toEqual(["comment:middle const"]);
    expect(kinds(comment[2])).toEqual(["comment:end */", "keyword:const"]);
    const text = colour("a.ts", "const a = `one", "two ${b}", "three`; let c");
    expect(kinds(text[1])).toEqual(["string:two ${", "string:}"]);
    expect(kinds(text[2])).toEqual(["string:three`", "keyword:let"]);
    expect(kinds(colour("a.py", '"""a', "b", 'c""" x')[1])).toEqual(["string:b"]);
  });

  it("colours a pattern between slashes whole, so the marks inside it open nothing", () => {
    const lines = colour("a.ts", "text.replace(/`([^`]+)`/g, \"x\");", "const docs = /\\.md$|(^|\\/)docs\\//;", "return /it's/.test(a);", "const next = 1;");
    expect(kinds(lines[0])).toEqual(["string:/`([^`]+)`/g", 'string:"x"']);
    expect(kinds(lines[1])).toEqual(["keyword:const", "string:/\\.md$|(^|\\/)docs\\//"]);
    expect(kinds(lines[2])).toEqual(["keyword:return", "string:/it's/"]);
    expect(kinds(lines[3])).toEqual(["keyword:const", "number:1"]);
  });

  it("takes a slash after a value for a division", () => {
    expect(kinds(colour("a.ts", "const half = total / 2 / count;")[0])).toEqual(["keyword:const", "number:2"]);
    expect(kinds(colour("a.ts", "const part = (a + b) / list[0] / c;")[0])).toEqual(["keyword:const", "number:0"]);
  });

  it("follows template text inside an expression of template text, over lines", () => {
    const lines = colour("a.ts", "const a = `x ${on ? `<a href=\"https://b\">${c}</a>` : { d: 1 }} y`; let e", "const f = `one ${g(", "  `it's`,", ")} two`; let h", "const i = 2;");
    expect(kinds(lines[0])).toEqual(["keyword:const", "string:`x ${", 'string:`<a href="https://b">${', "string:}</a>`", "number:1", "string:} y`", "keyword:let"]);
    expect(kinds(lines[2])).toEqual(["string:`it's`"]);
    expect(kinds(lines[3])).toEqual(["string:} two`", "keyword:let"]);
    expect(kinds(lines[4])).toEqual(["keyword:const", "number:2"]);
  });

  it("leaves an apostrophe inside a word of YAML alone", () => {
    expect(kinds(colour("a.yml", "note: it's on # why")[0])).toEqual(["comment:# why"]);
  });

  it("follows the lines before and after the change apart", () => {
    const result = colourLines("a.ts", [
      { kind: "removed", text: "/* old" },
      { kind: "added", text: "const kept = 1;" },
      { kind: "unchanged", text: "const next = 2;" },
    ]);
    expect(kinds(result[1])).toEqual(["keyword:const", "number:1"]);
    expect(kinds(result[2])).toEqual(["keyword:const", "number:2"]);
  });

  it("gives back every line of this module's sources unaltered", () => {
    const folder = join(__dirname, "..", "what-changed");
    for (const name of readdirSync(folder).filter((entry) => entry.endsWith(".ts"))) {
      const lines = readFileSync(join(folder, name), "utf8").split("\n");
      const pieces = colour(name, ...lines);
      lines.forEach((line, at) => expect(joined(pieces[at])).toBe(line));
    }
  });

  it("finishes at once on a hostile line of a hundred thousand characters", () => {
    const hostile = ['"\\'.repeat(50_000), "'".repeat(100_000), "/*".repeat(50_000), "`".repeat(100_000), "<a ".repeat(33_000), "\\".repeat(100_000), "0.".repeat(50_000), "a".repeat(100_000), "=/[".repeat(33_000), "`${".repeat(33_000)];
    for (const path of ["a.ts", "a.json", "a.html", "a.css", "a.scss", "a.py", "a.sh", "a.yml", "a.md"]) {
      const started = Date.now();
      const pieces = colour(path, ...hostile);
      expect(Date.now() - started).toBeLessThan(2000);
      hostile.forEach((line, at) => expect(joined(pieces[at])).toBe(line));
    }
  });
});
