/**
 * The mark store, the proxy's own routes, and the commands that make both reachable.
 *
 * The path this file exercises is the whole point of the tool: the operator points at something in a
 * browser and the agent finds a file. So it is tested end to end — a real POST to a real proxy in
 * front of a real (fake) upstream, ending at a real file on disk — rather than as three units that
 * each pass while the seam between them leaks.
 *
 * Two of its assertions are about things not happening, and they are here because both are easy to
 * lose in a port. The companion's validated-write surface must stay narrow; the store must not
 * quietly acquire an expiry.
 */

import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";

import { clearMarks, marksDir, MARKS_DIR, readMarks, todosPath, writeMark } from "../annotate/store";
import { describeMark, parseMark, type MarkPayload } from "../annotate/mark";
import { startProxy, type ProxyHandle } from "../annotate/proxy";
import { MARK_ROUTE, OVERLAY_ROUTE } from "../annotate/overlay";
import { startFakeUpstream, type FakeUpstreamHandle } from "./helpers/fake-upstream";

const REPO_ROOT = join(__dirname, "..", "..", "..");

/** A well-formed posted mark, of the shape the capture source produces. */
function payload(overrides: Partial<MarkPayload> = {}): MarkPayload {
  return parseMark({
    note: "this red is not our red",
    url: "http://127.0.0.1:7318/checkout",
    selector: "#buy",
    selectorBasis: "id",
    selectorNote: "an author-written id",
    element: { tag: "button", id: "buy", classes: ["cta"], attributes: {}, text: "Buy now" },
    ancestorPath: [{ tag: "body", classes: [], nthOfType: 1 }],
    computedStyles: { "background-color": "rgb(255, 45, 85)" },
    geometry: { x: 20, y: 10, width: 100, height: 40, viewportWidth: 1280, viewportHeight: 800, devicePixelRatio: 2 },
    ...overrides,
  });
}

let root: string;
let dir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "annotate-store-"));
  dir = marksDir(root);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("writing a mark", () => {
  it("lands as a file readable without any further step", async () => {
    const written = await writeMark(dir, payload());

    const onDisk = JSON.parse(await readFile(written.path, "utf-8"));
    expect(onDisk.note).toBe("this red is not our red");
    expect(onDisk.selector).toBe("#buy");
    expect(onDisk.id).toBe(written.mark.id);
    // Legible as prose too, which is what survives the selector going stale.
    expect(describeMark(onDisk)).toContain("Buy now");
  });

  it("stamps identity and time itself rather than trusting the page's", async () => {
    const at = new Date("2026-08-19T09:30:00.000Z");
    const written = await writeMark(dir, payload(), { now: () => at, id: "cafe1234" });

    expect(written.mark.createdAt).toBe("2026-08-19T09:30:00.000Z");
    // A sortable stamp leads the filename, so a directory listing is already the reading order.
    expect(written.path.endsWith("20260819T093000Z-cafe1234.json")).toBe(true);
  });

  it("creates the store on first use rather than requiring a setup step", async () => {
    await expect(readdir(dir)).rejects.toThrow();
    await writeMark(dir, payload());
    expect((await readdir(dir)).length).toBe(1);
  });
});

describe("reading marks", () => {
  it("returns them oldest first", async () => {
    await writeMark(dir, payload({ note: "second" }), { now: () => new Date("2026-08-19T10:00:00Z"), id: "bbb" });
    await writeMark(dir, payload({ note: "first" }), { now: () => new Date("2026-08-19T09:00:00Z"), id: "aaa" });

    expect((await readMarks(dir)).marks.map((mark) => mark.note)).toEqual(["first", "second"]);
  });

  it("reads an absent store as no marks rather than as an error", async () => {
    expect(await readMarks(dir)).toEqual({ marks: [], unreadable: [] });
  });

  it("reports a file it cannot read instead of deleting it or ignoring it", async () => {
    await writeMark(dir, payload());
    await writeFile(join(dir, "20260819T090000Z-broken.json"), "{ half-written", "utf-8");

    const listing = await readMarks(dir);
    expect(listing.marks).toHaveLength(1);
    expect(listing.unreadable).toHaveLength(1);
    // Evidence of something going wrong, kept: removing it removes the evidence too.
    expect((await readdir(dir)).length).toBe(2);
  });
});

describe("the store's lifecycle errs toward keeping marks", () => {
  it("does not consume a mark by reading it", async () => {
    await writeMark(dir, payload());
    await readMarks(dir);
    await readMarks(dir);

    // Destructive reads lose marks whenever two sessions look at once, and the operator cannot tell
    // that apart from the agent having ignored them.
    expect((await readMarks(dir)).marks).toHaveLength(1);
  });

  it("removes a mark only when explicitly asked", async () => {
    const first = await writeMark(dir, payload({ note: "keep me" }), { id: "keep0001" });
    await writeMark(dir, payload({ note: "clear me" }), { id: "drop0001" });

    const removed = await clearMarks(dir, { id: "drop0001" });
    expect(removed).toHaveLength(1);
    expect((await readMarks(dir)).marks.map((mark) => mark.note)).toEqual(["keep me"]);

    await clearMarks(dir);
    expect((await readMarks(dir)).marks).toHaveLength(0);
    expect(first.path).toContain("keep0001");
  });

  it("states the lifecycle in the module rather than leaving it to be inferred", () => {
    // The lifecycle is a decision, not an implementation detail, and a comment block is the thing a
    // port drops most easily.
    const source = readFileSync(join(__dirname, "..", "annotate", "store.ts"), "utf-8");
    expect(source).toContain("LIFECYCLE");
    expect(source).toContain("errs toward keeping marks");
  });
});

describe("a saved mark says so in its project's todos", () => {
  let projectsDir: string;
  let todos: string;

  beforeEach(async () => {
    projectsDir = await mkdtemp(join(tmpdir(), "annotate-projects-"));
    await mkdir(join(projectsDir, "blog"), { recursive: true });
    todos = todosPath(projectsDir, "blog");
  });
  afterEach(async () => {
    await rm(projectsDir, { recursive: true, force: true });
  });

  it("appends one line naming the mark, the page and what was said", async () => {
    const written = await writeMark(dir, payload({ project: "blog" }), { id: "cafe1234", todosPath: todos });

    expect(written.routedTo).toBe(todos);
    const text = await readFile(todos, "utf-8");
    expect(text).toContain("## Marks from the browser");
    expect(text).toContain("- [ ] mark `cafe1234` on /checkout — this red is not our red");
    // The proxy's own ephemeral port is noise; the page path is what a reader recognises.
    expect(text).not.toContain("127.0.0.1:7318");
  });

  it("writes the heading once and then just adds lines under it", async () => {
    await writeMark(dir, payload({ project: "blog" }), { id: "aaa11111", todosPath: todos });
    await writeMark(dir, payload({ project: "blog", note: "and this gap" }), { id: "bbb22222", todosPath: todos });

    const text = await readFile(todos, "utf-8");
    expect(text.match(/## Marks from the browser/g)).toHaveLength(1);
    expect(text).toContain("aaa11111");
    expect(text).toContain("bbb22222");
  });

  it("starts a new group rather than writing around something the operator added since", async () => {
    await writeMark(dir, payload({ project: "blog" }), { id: "aaa11111", todosPath: todos });
    await writeFile(todos, `${await readFile(todos, "utf-8")}\n## Something the operator wrote\n\n- [ ] by hand\n`, "utf-8");
    await writeMark(dir, payload({ project: "blog" }), { id: "bbb22222", todosPath: todos });

    const text = await readFile(todos, "utf-8");
    // Append-only: the hand-written section is untouched and the new mark opens its own group.
    expect(text).toContain("- [ ] by hand");
    expect(text.match(/## Marks from the browser/g)).toHaveLength(2);
    expect(text.indexOf("bbb22222")).toBeGreaterThan(text.indexOf("by hand"));
  });

  it("keeps an existing todos file's own content and ends the file with a newline", async () => {
    await writeFile(todos, "# Todos\n\n- [ ] something already here\n", "utf-8");
    await writeMark(dir, payload({ project: "blog" }), { id: "cafe1234", todosPath: todos });

    const text = await readFile(todos, "utf-8");
    expect(text.startsWith("# Todos\n\n- [ ] something already here\n")).toBe(true);
    expect(text.endsWith("\n")).toBe(true);
  });

  it("collapses a note written across several lines into the one line it has", async () => {
    await writeMark(dir, payload({ project: "blog", note: "the fade\nis  wrong\n\nand slow" }), {
      id: "cafe1234",
      todosPath: todos,
    });

    const lines = (await readFile(todos, "utf-8")).split("\n").filter((line) => line.includes("cafe1234"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("the fade is wrong and slow");
  });

  it("says the operator pointed without typing rather than leaving the line blank", async () => {
    await writeMark(dir, payload({ project: "blog", note: "" }), { id: "cafe1234", todosPath: todos });
    expect(await readFile(todos, "utf-8")).toContain("pointed without typing");
  });

  it("loses nothing when the todos file cannot be written", async () => {
    // A directory where the file should be: the write fails for a reason no retry fixes.
    const blocked = todosPath(projectsDir, "blocked");
    await mkdir(blocked, { recursive: true });

    const written = await writeMark(dir, payload({ project: "blocked" }), { id: "cafe1234", todosPath: blocked });

    expect(written.routedTo).toBeNull();
    // The mark is what matters, and the mark is on disk.
    expect(JSON.parse(await readFile(written.path, "utf-8")).id).toBe("cafe1234");
    expect((await readMarks(dir)).marks).toHaveLength(1);
  });

  it("routes nothing, and says nothing, for a mark with no project on it", async () => {
    const written = await writeMark(dir, payload(), { id: "cafe1234", todosPath: todos });

    expect(written.routedTo).toBeNull();
    expect((await readMarks(dir)).marks).toHaveLength(1);
    await expect(readFile(todos, "utf-8")).rejects.toThrow();
  });

  it("puts a project's todos where the rest of the workflow already looks for them", () => {
    expect(todosPath("/repo/domains/it/projects", "blog")).toBe("/repo/domains/it/projects/blog/todos.md");
  });
});

describe("marks are kept out of version control", () => {
  it("is gitignored at the path the store actually writes to", () => {
    const gitignore = readFileSync(join(REPO_ROOT, ".gitignore"), "utf-8");
    expect(MARKS_DIR).toBe("assistant/annotations");
    expect(gitignore).toContain(`/${MARKS_DIR}/`);
  });
});

describe("the companion's write surface is untouched", () => {
  it("still accepts exactly the four validated command cores it did before", () => {
    // Read as source rather than imported: the companion loads the repo config at module scope, which
    // is unloadable under this transform. The claim is about the list, and the list is text.
    const source = readFileSync(join(__dirname, "..", "dashboard", "server.ts"), "utf-8");
    const block = source.slice(source.indexOf("const WRITE_CORES"), source.indexOf("export interface ServeContext"));
    const commands = [...block.matchAll(/^\s+"?([a-z-]+)"?:\s*\w+Core,$/gm)].map((match) => match[1]);

    expect(commands.sort()).toEqual(["answer-card", "claim-task", "complete", "update-status"]);
    // The proxy writes marks itself precisely so this list never has to grow a free-form entry.
    expect(block).not.toContain("mark");
  });
});

describe("posting a mark to the proxy", () => {
  let upstream: FakeUpstreamHandle;
  let proxy: ProxyHandle;

  beforeEach(async () => {
    upstream = await startFakeUpstream();
    proxy = await startProxy({ target: upstream.origin, port: 0, marksDir: dir });
  });
  afterEach(async () => {
    await proxy.close();
    await upstream.close();
  });

  const at = (path: string): string => `http://127.0.0.1:${proxy.port}${path}`;

  it("results in a file on disk, with nothing else required", async () => {
    const response = await fetch(at(MARK_ROUTE), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload()),
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.ok).toBe(true);

    const listing = await readMarks(dir);
    expect(listing.marks).toHaveLength(1);
    expect(listing.marks[0].note).toBe("this red is not our red");
    expect(JSON.parse(await readFile(body.path, "utf-8")).id).toBe(body.id);
  });

  it("refuses a malformed mark out loud rather than storing nonsense", async () => {
    const response = await fetch(at(MARK_ROUTE), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ note: "no selector here" }),
    });

    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/selector/);
    expect((await readMarks(dir)).marks).toHaveLength(0);
  });

  it("serves the overlay itself, so the injected tag is same-origin with the page", async () => {
    const response = await fetch(at(OVERLAY_ROUTE));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("javascript");
    expect(response.headers.get("cache-control")).toBe("no-store");

    const script = await response.text();
    expect(script).toContain("attachShadow");
    expect(script).toContain("__annotateBuildMark");
  });

  it("never forwards its own routes upstream", async () => {
    await fetch(at(OVERLAY_ROUTE));
    await fetch(at("/__annotate__/nothing-here"));

    expect(upstream.seen.some((entry) => entry.url.includes("__annotate__"))).toBe(false);
  });

  it("answers an unknown reserved path itself rather than passing it on", async () => {
    const response = await fetch(at("/__annotate__/nothing-here"));
    expect(response.status).toBe(404);
    expect((await response.json()).error).toContain("__annotate__");
  });

  it("says so plainly when it was started with nowhere to write", async () => {
    const homeless = await startProxy({ target: upstream.origin, port: 0 });
    try {
      const response = await fetch(`http://127.0.0.1:${homeless.port}${MARK_ROUTE}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload()),
      });
      expect(response.status).toBe(500);
      expect((await response.json()).error).toContain("nowhere to write");
    } finally {
      await homeless.close();
    }
  });
});

describe("a proxied session stamps every mark with the project it was started for", () => {
  let upstream: FakeUpstreamHandle;
  let proxy: ProxyHandle;
  let projectsDir: string;
  let todos: string;

  beforeEach(async () => {
    projectsDir = await mkdtemp(join(tmpdir(), "annotate-projects-"));
    await mkdir(join(projectsDir, "blog"), { recursive: true });
    todos = todosPath(projectsDir, "blog");

    upstream = await startFakeUpstream();
    proxy = await startProxy({ target: upstream.origin, port: 0, marksDir: dir, project: "blog", todosPath: todos });
  });
  afterEach(async () => {
    await proxy.close();
    await upstream.close();
    await rm(projectsDir, { recursive: true, force: true });
  });

  const post = async (body: unknown): Promise<any> => {
    const response = await fetch(`http://127.0.0.1:${proxy.port}${MARK_ROUTE}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return response.json();
  };

  it("lands a stamped mark and a line in that project's todos, in one post", async () => {
    const body = await post(payload());

    expect(body.ok).toBe(true);
    expect(body.routedTo).toBe(todos);

    const listing = await readMarks(dir);
    expect(listing.marks[0].project).toBe("blog");
    expect(describeMark(listing.marks[0])).toContain("project:  blog");
    expect(await readFile(todos, "utf-8")).toContain(`mark \`${body.id}\``);
  });

  it("stamps its own project over whatever the page claimed", async () => {
    // The body comes from a page, and a page can say anything. Identity, time and project are the
    // proxy's to assign.
    await post({ ...payload(), project: "some-other-project" });

    expect((await readMarks(dir)).marks[0].project).toBe("blog");
    expect(await readFile(todos, "utf-8")).not.toContain("some-other-project");
  });

  it("still saves the mark when the todos line cannot be written", async () => {
    const blocked = await startProxy({
      target: upstream.origin,
      port: 0,
      marksDir: dir,
      project: "blog",
      todosPath: join(projectsDir, "gone", "todos.md"),
    });
    try {
      const response = await fetch(`http://127.0.0.1:${blocked.port}${MARK_ROUTE}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload()),
      });
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body.ok).toBe(true);
      expect(body.routedTo).toBeNull();
      expect((await readMarks(dir)).marks).toHaveLength(1);
    } finally {
      await blocked.close();
    }
  });
});

describe("both commands are reachable without being remembered", () => {
  /**
   * Read from the CLI source rather than by running it, matching the existing parity check: the
   * failure being guarded against is a command that dispatches and is never mentioned in the help,
   * and both halves are text in one file. This arc has shipped that failure twice.
   */
  const source = readFileSync(join(__dirname, "..", "cli.ts"), "utf-8");

  function dispatched(): string[] {
    return [...source.matchAll(/^\s{4}"([a-z][a-z0-9-]*)":\s*cmd[A-Za-z]+,$/gm)].map((match) => match[1]);
  }

  function documented(): string[] {
    const block = source.slice(source.indexOf("\nCommands:\n"), source.indexOf("\nAll args as JSON."));
    return [...block.matchAll(/^ {2}([a-z][a-z0-9-]*) /gm)].map((match) => match[1]);
  }

  it.each(["annotate-proxy", "marks"])("dispatches %s and documents it in the same file", (command) => {
    expect(dispatched()).toContain(command);
    expect(documented()).toContain(command);
  });

  it("leaves the dispatch-versus-help parity check finding no discrepancy", () => {
    expect(dispatched().filter((command) => !documented().includes(command))).toEqual([]);
    expect(documented().filter((command) => !dispatched().includes(command))).toEqual([]);
  });

  it("names the store's location in the command rather than expecting it to be remembered", () => {
    // marks resolves the directory itself from the repo root. A channel that depends on knowing
    // which directory to look in is a channel that goes unused.
    const block = source.slice(source.indexOf("async function cmdMarks"), source.indexOf("async function cmdGenDashboard"));
    expect(block).toContain("marksDir(config.rootDir)");
    expect(block).toContain("describeMark");
  });

  it("starts the proxy on localhost with the store already wired in", () => {
    const block = source.slice(
      source.indexOf("async function cmdAnnotateProxy"),
      source.indexOf("async function cmdMarks"),
    );
    expect(block).toContain("marksDir: marksDir(config.rootDir)");
    expect(block).toContain("DEFAULT_PROXY_PORT");
    // A proxy started without a target has nothing to be in front of.
    expect(block).toContain("Missing required: target");
  });

  it("resolves the project against the projects directory before it starts anything", () => {
    const block = source.slice(
      source.indexOf("async function cmdAnnotateProxy"),
      source.indexOf("async function cmdMarks"),
    );
    // Aliases come from every mounted workspace (one projects folder in legacy mode).
    expect(block).toContain("resolveProject(projectsDirs(config.instance), projectArg)");
    // Both halves of attribution wired from the one validated alias, the todos in the project's own workspace.
    expect(block).toContain("todosPath: todosPath(todosFolder, project)");
    expect(block).toContain("project,");
  });
});
