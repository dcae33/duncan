import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { releaseLock, tryLock } from "../heavy/registry";
import { historyMove, MOVE_STEPS, type MoveRequest } from "../room/history";

/** What happened leaves a file word for word: copied first, checked, and only then taken away. */

let root: string;
let project: string;
const path = (name: string): string => join(project, name);
const put = (name: string, content: string | Buffer): void => {
  mkdirSync(join(path(name), ".."), { recursive: true });
  writeFileSync(path(name), content);
};
const read = (name: string): string => (existsSync(path(name)) ? readFileSync(path(name), "utf-8") : "");
const times = (whole: string, part: string): number => whole.split(part).length - 1;
const history = (): string => (existsSync(path("history")) ? readdirSync(path("history")).filter((name) => name.endsWith(".md")).sort().map((name) => read(join("history", name))).join("") : "");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "history-move-"));
  project = join(root, "workspaces", "home", "projects", "bakery");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
  put("now.md", "# Now\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const move = (take?: string[], more: Partial<MoveRequest> = {}) => historyMove({ rootDir: root, projectDir: project, project: "bakery", file: "todos.md", today: "2026-12-24", ...(take === undefined ? {} : { take }), ...more });

const OVENS = "## Ovens, 2026-10-03\n\nThe old oven went.\n\n### Its parts\n\n- [x] the door\n\n";
const FLOUR = "## Flour\n\n- [x] Sacks came 2026-11-05\n- [ ] Order rye\n";
const TODOS = `# Todos\n\n${OVENS}${FLOUR}`;

describe("history-move", () => {
  it("moves a section with what stands under it into the month it carries, each under a line with its file and day", async () => {
    put("todos.md", TODOS);
    const answer = await move(["## Ovens, 2026-10-03"]);
    expect(read("todos.md")).toBe(`# Todos\n\n${FLOUR}`);
    expect(read("history/2026-10.md")).toBe(`# History 2026-10\n\n> From todos.md, moved 2026-12-24\n\n${OVENS}`);
    expect(answer.moved).toEqual([expect.objectContaining({ first: "## Ovens, 2026-10-03", to: "history/2026-10.md" })]);
  });

  it("moves a ticked item with what is indented under it, and puts a piece without a date into today's month", async () => {
    put("todos.md", "- [x] Paint\n  blue, twice\n\n  and dry\n- [ ] Sand\n- [x] Sweep 2026-09-01\n");
    await move(["- [x] Paint", "- [x] Sweep 2026-09-01"]);
    expect(read("todos.md")).toBe("- [ ] Sand\n");
    expect(read("history/2026-12.md")).toContain("- [x] Paint\n  blue, twice\n\n  and dry\n");
    expect(read("history/2026-09.md")).toContain("- [x] Sweep 2026-09-01\n");
  });

  it("appends to a month that exists, in the order moved", async () => {
    put("todos.md", "## A\n\none\n## B\n\ntwo\n## C\n");
    await move(["## B"]);
    await move(["## A"]);
    expect(history().indexOf("## B")).toBeLessThan(history().indexOf("## A"));
    expect(times(history(), "# History 2026-12")).toBe(1);
  });

  it.each([
    ["CRLF", "\r\n"],
    ["a lone CR", "\r"],
    ["LF", "\n"],
  ])("keeps every byte with line ends of %s, without a last line end and with bytes that are no text", async (_name, end) => {
    const piece = Buffer.concat([Buffer.from(`## Old${end}${end}caf\u00e9 \u{1F35E} `), Buffer.from([0xff, 0xfe, 0x85, 0xa0]), Buffer.from(`${end}last words`)]);
    const head = Buffer.from(`# T${end}${end}## Keep${end}- [ ] one${end}`);
    put("todos.md", Buffer.concat([head, piece]));
    await move(["## Old"]);
    expect(readFileSync(path("todos.md")).equals(head)).toBe(true);
    expect(readFileSync(path("history/2026-12.md")).includes(piece)).toBe(true);
  });

  it("tells two pieces with the same words apart by where they stand, and refuses to guess", async () => {
    put("todos.md", "## Day\n\n- [x] Sweep\n\n## Night\n\n- [x] Sweep\n");
    await expect(move(["- [x] Sweep"])).rejects.toThrow(/2 pieces.*L3:.*L7:/s);
    expect(history()).toBe("");
    const listed = await move();
    const ids = listed.movable!.filter(({ first }) => first === "## Day" || first === "## Night").map(({ id }) => id);
    await move(ids);
    expect(times(history(), "- [x] Sweep")).toBe(2);
    expect(read("todos.md")).toBe("");
  });

  it("refuses the whole list when one piece is not there, and takes a piece inside another only once", async () => {
    put("todos.md", TODOS);
    await expect(move(["## Flour", "## Salt"])).rejects.toThrow(/## Salt/);
    expect(read("todos.md")).toBe(TODOS);
    expect(history()).toBe("");
    await move(["## Ovens, 2026-10-03", "### Its parts", "- [x] the door"]);
    expect(times(history(), "- [x] the door")).toBe(1);
  });

  it("moves a piece that holds the line which introduces a piece", async () => {
    const piece = "## Quote\n\n> From todos.md, moved 2026-12-24\n\n## Sub is next\n";
    put("todos.md", `# T\n\n## Quote\n\n> From todos.md, moved 2026-12-24\n\n## Sub is next\n`);
    await move(["## Quote"]);
    await move(["## Sub is next"]);
    expect(read("todos.md")).toBe("# T\n\n");
    expect(times(history(), piece.slice(0, piece.indexOf("## Sub")))).toBe(1);
    expect(times(history(), "## Sub is next")).toBe(1);
  });

  const stopped = (at: string, count = 1) => {
    let seen = 0;
    return (step: string): void => {
      if (step === at && ++seen === count) throw new Error(`stopped at ${at}`);
    };
  };
  const STOPS = [...MOVE_STEPS.map((step) => [step, 1] as const), ["month-written", 2] as const];

  it.each(STOPS)("ends a move stopped at %s (%i) with each piece exactly once, by a second run of the same list", async (step, count) => {
    put("history/2026-10.md", "# History 2026-10\n\nolder words\n");
    put("todos.md", TODOS);
    const take = ["## Ovens, 2026-10-03", "- [x] Sacks came 2026-11-05"];
    await expect(move(take, { stop: stopped(step, count) })).rejects.toThrow("stopped");
    for (const piece of [OVENS, "- [x] Sacks came 2026-11-05\n"]) expect(times(read("todos.md") + history(), piece)).toBeGreaterThanOrEqual(1);
    await move(take);
    await move(take);
    for (const piece of [OVENS, "- [x] Sacks came 2026-11-05\n", "older words", "- [ ] Order rye\n"]) expect(times(read("todos.md") + history(), piece)).toBe(1);
    expect(read("todos.md")).toBe("# Todos\n\n## Flour\n\n- [ ] Order rye\n");
  });

  it.each(STOPS)("finishes a move stopped at %s (%i) before another list", async (step, count) => {
    put("todos.md", TODOS);
    await expect(move(["## Ovens, 2026-10-03", "- [x] Sacks came 2026-11-05"], { stop: stopped(step, count) })).rejects.toThrow("stopped");
    await move(["- [ ] Order rye"]);
    for (const piece of [OVENS, "- [x] Sacks came 2026-11-05\n", "- [ ] Order rye\n"]) expect(times(read("todos.md") + history(), piece)).toBe(1);
  });

  it("keeps what somebody added to a month's file and to the source between a stop and the next run", async () => {
    put("todos.md", TODOS);
    await expect(move(["## Ovens, 2026-10-03"], { stop: stopped("month-written") })).rejects.toThrow("stopped");
    put("history/2026-10.md", `${read("history/2026-10.md")}a line by hand`);
    put("todos.md", `${read("todos.md")}- [ ] added meanwhile\n`);
    await move(["## Ovens, 2026-10-03"]);
    expect(history()).toContain("a line by hand");
    expect(times(history(), OVENS)).toBe(1);
    expect(read("todos.md")).toBe(`# Todos\n\n${FLOUR}- [ ] added meanwhile\n`);
  });

  it("writes the piece again where somebody took the month's file back before the next run", async () => {
    put("history/2026-10.md", "# History 2026-10\n");
    put("todos.md", TODOS);
    await expect(move(["## Ovens, 2026-10-03"], { stop: stopped("months-written") })).rejects.toThrow("stopped");
    put("history/2026-10.md", "# History 2026-10\nanother\n");
    await move(["## Ovens, 2026-10-03"]);
    expect(history()).toContain("another\n");
    expect(times(history(), OVENS)).toBe(1);
    expect(read("todos.md")).not.toContain("The old oven went.");
  });

  it("leaves in the source a piece that was changed after it was copied, and says so", async () => {
    put("todos.md", TODOS);
    await expect(move(["## Ovens, 2026-10-03"], { stop: stopped("months-written") })).rejects.toThrow("stopped");
    put("todos.md", TODOS.replace("The old oven went.", "The old oven went. It was sold."));
    const answer = await move(["## Ovens, 2026-10-03"]);
    expect(read("todos.md")).toContain("It was sold.");
    expect(history()).toContain(OVENS);
    expect(answer.left).toEqual([expect.stringContaining("## Ovens, 2026-10-03")]);
  });

  it("takes only the piece itself when text was added after it since", async () => {
    put("todos.md", "## A\n\nwords");
    await expect(move(["## A"], { stop: stopped("months-written") })).rejects.toThrow("stopped");
    put("todos.md", "## A\n\nwords\n\n---\n\n## B\n");
    await move(["## A"]);
    expect(read("todos.md")).toBe("\n\n---\n\n## B\n");
  });

  it("leaves in the source a piece that grew after it was copied", async () => {
    put("todos.md", TODOS);
    await expect(move(["## Ovens, 2026-10-03"], { stop: stopped("months-written") })).rejects.toThrow("stopped");
    const grown = TODOS.replace("- [x] the door\n\n", "- [x] the door\n\nThe hinge is still to find.\n\n");
    put("todos.md", grown);
    const answer = await move(["## Ovens, 2026-10-03"]);
    expect(read("todos.md")).toBe(grown);
    expect(history()).toContain(OVENS);
    expect(answer.left).toHaveLength(1);
  });

  it("does not let a fence that is never closed swallow the headings after it", async () => {
    put("todos.md", "## A\n\n```\nhalf\n\n## B\n\n- [ ] open\n");
    await move(["## A"]);
    expect(read("todos.md")).toBe("## B\n\n- [ ] open\n");
  });

  it("takes lines named as a range, and refuses a range the file does not have", async () => {
    put("todos.md", "one\ntwo\nthree\n");
    for (const range of ["L0-1", "L2-1", "L2-9"]) await expect(move([range])).rejects.toThrow("no lines");
    await move(["L2-2"]);
    expect(read("todos.md")).toBe("one\nthree\n");
  });

  it("finishes a stopped move whose file and headings hold letters of no single byte", async () => {
    put("brot-\u0142.md", "## Zakwas \u{1F35E}\n\nold\n");
    const take = ["## Zakwas \u{1F35E}"];
    await expect(move(take, { file: "brot-\u0142.md", stop: stopped("months-written") })).rejects.toThrow("stopped");
    put("brot-\u0142.md", "## Zakwas \u{1F35E}\n\nold, and changed\n");
    const answer = await move(take, { file: "brot-\u0142.md" });
    expect(answer.moved).toEqual([]);
    expect(answer.left).toEqual([expect.stringContaining(take[0])]);
    expect(read("brot-\u0142.md")).toContain("and changed");
  });

  it("does not write over what was saved while the source was being written", async () => {
    put("todos.md", TODOS);
    const meanwhile = `${TODOS}- [ ] saved meanwhile\n`;
    let isSaved = false;
    const stop = (step: string): void => {
      if (step === "source-ready" && !isSaved) {
        isSaved = true;
        put("todos.md", meanwhile);
      }
    };
    await expect(move(["## Ovens, 2026-10-03"], { stop })).rejects.toThrow("changed while");
    expect(read("todos.md")).toBe(meanwhile);
    await move(["## Ovens, 2026-10-03"]);
    expect(read("todos.md")).toBe(`# Todos\n\n${FLOUR}- [ ] saved meanwhile\n`);
    expect(times(history(), OVENS)).toBe(1);
  });

  describe("a month is only ever added to", () => {
    const month = "history/2026-10.md";
    const take = ["## Ovens, 2026-10-03"];
    const unbroken = async (): Promise<string> => {
      put(month, "# History 2026-10\n\nolder words\n");
      put("todos.md", TODOS);
      await move(take);
      return read(month);
    };

    it("keeps what another program appended just before the month was written", async () => {
      put(month, "# History 2026-10\n");
      put("todos.md", TODOS);
      await move(take, { stop: (step) => (step === "written-down" ? appendFileSync(path(month), "saved by hand\n") : undefined) });
      expect(history()).toContain("saved by hand\n");
      expect(times(history(), OVENS)).toBe(1);
    });

    it("writes into the file that is there, never a new one in its place", async () => {
      put(month, "# History 2026-10\n");
      put("todos.md", TODOS);
      const before = statSync(path(month)).ino;
      await move(take);
      expect(statSync(path(month)).ino).toBe(before);
    });

    it.each([1, 3, 20, 45, 60])("ends to the byte as an unbroken move after a stop %i bytes into the append", async (cut) => {
      const whole = await unbroken();
      rmSync(path("history"), { recursive: true });
      const start = "# History 2026-10\n\nolder words\n";
      put(month, start);
      put("todos.md", TODOS);
      await expect(move(take, { stop: stopped("written-down") })).rejects.toThrow("stopped");
      put(month, whole.slice(0, start.length + cut));
      await move(take);
      expect(read(month)).toBe(whole);
    });

    it("finishes a half written append that something was appended before", async () => {
      const whole = await unbroken();
      rmSync(path("history"), { recursive: true });
      const start = "# History 2026-10\n\nolder words\n";
      put(month, start);
      put("todos.md", TODOS);
      await expect(move(take, { stop: stopped("written-down") })).rejects.toThrow("stopped");
      put(month, `${start}by hand\n${whole.slice(start.length, -12)}`);
      await move(take);
      expect(read(month)).toBe(`${start}by hand\n${whole.slice(start.length)}`);
    });
  });

  describe("a lock that another took over", () => {
    const takeOver = (at: string) => (step: string): void => {
      if (step !== at) return;
      rmSync(path("history/.move.lock"), { recursive: true });
      mkdirSync(path("history/.move.lock"));
      writeFileSync(path("history/.move.lock/holder"), "another");
    };

    it("stops before a month is written", async () => {
      put("todos.md", TODOS);
      await expect(move(["## Ovens, 2026-10-03"], { stop: takeOver("written-down") })).rejects.toThrow("took over");
      expect(history()).toBe("");
      expect(read("todos.md")).toBe(TODOS);
      expect(existsSync(path("history/.move.lock"))).toBe(true);
    });

    it("stops before the move is written down", async () => {
      put("todos.md", TODOS);
      const pick = (): string[] => {
        takeOver("picked")("picked");
        return ["## Flour"];
      };
      await expect(move(undefined, { pick })).rejects.toThrow("took over");
      expect(existsSync(path("history/.move.json"))).toBe(false);
    });

    it("does not give back a lock that names another holder", async () => {
      put("todos.md", TODOS);
      // The folder and its owner stay as they were: only the holder's name is another's.
      await expect(move(["## Flour"], { stop: (step) => (step === "written-down" ? writeFileSync(path("history/.move.lock/holder"), "another") : undefined) })).rejects.toThrow("took over");
      expect(existsSync(path("history/.move.lock"))).toBe(true);
    });

    it("stops before the source is written", async () => {
      put("todos.md", TODOS);
      await expect(move(["## Ovens, 2026-10-03"], { stop: takeOver("source-ready") })).rejects.toThrow("took over");
      expect(read("todos.md")).toBe(TODOS);
    });

    it("leaves what was written down to the one that holds the project now", async () => {
      put("todos.md", TODOS);
      await expect(move(["## Ovens, 2026-10-03"], { stop: takeOver("source-written") })).rejects.toThrow("took over");
      expect(existsSync(path("history/.move.json"))).toBe(true);
    });
  });

  it.each([
    ["at its end", ""],
    ["when the file was added to since", "\n- [ ] added\n"],
  ])("finishes a stopped move of named lines, a heading with parts under it, %s", async (_name, added) => {
    const closing = "### ovens\n\nwords\n\n### detail\n\nmore\n";
    put("todos.md", `${closing}## Keep\n${added}`);
    await expect(move(["L1-7"], { stop: stopped("months-written") })).rejects.toThrow("stopped");
    put("todos.md", `${read("todos.md")}- [ ] after\n`);
    const answer = await move(["L1-7"]);
    expect(answer).not.toHaveProperty("left");
    expect(read("todos.md")).toBe(`## Keep\n${added}- [ ] after\n`);
    expect(times(history(), closing)).toBe(1);
  });

  it("takes named lines only where they still start a line and end one", async () => {
    put("todos.md", "keep\nlast words");
    await expect(move(["L2-2"], { stop: stopped("months-written") })).rejects.toThrow("stopped");
    put("todos.md", "keep\nlast words and more\n");
    const answer = await move(["L2-2"]);
    expect(read("todos.md")).toBe("keep\nlast words and more\n");
    expect(answer.left).toHaveLength(1);
    expect(answer.moved).toEqual([]);
  });

  it("leaves the line of an earlier link behind when the section it stands in moves too", async () => {
    put("todos.md", "# T\n\n## A\n\none\n\n## B\n\ntwo\n\n## C\n");
    put("state/notes/a.md", "[b](../../todos.md#b)\n");
    await move(["## B"]);
    const left = '<a id="b"></a>"B" moved to [history/2026-12.md](history/2026-12.md).\n';
    expect(read("todos.md")).toBe(`# T\n\n## A\n\none\n\n${left}## C\n`);
    await move(["## A"]);
    expect(read("todos.md")).toBe(`# T\n\n${left}## C\n`);
  });

  it("moves a piece again that stayed because it had changed, and does not call it done", async () => {
    put("todos.md", TODOS);
    await expect(move(["## Ovens, 2026-10-03"], { stop: stopped("months-written") })).rejects.toThrow("stopped");
    put("todos.md", TODOS.replace("The old oven went.", "It was sold."));
    const first = await move(["## Ovens, 2026-10-03"]);
    expect(first.moved).toEqual([]);
    const second = await move(["## Ovens, 2026-10-03"]);
    expect(second.alreadyDone).toBeUndefined();
    expect(second.moved).toHaveLength(1);
    expect(read("todos.md")).not.toContain("It was sold.");
  });

  it("writes through a link, to the file it leads to, and keeps who may read it", async () => {
    mkdirSync(path("kept"));
    put("kept/todos.md", TODOS);
    chmodSync(path("kept/todos.md"), 0o600);
    symlinkSync(path("kept/todos.md"), path("todos.md"));
    await move(["## Flour"]);
    expect(lstatSync(path("todos.md")).isSymbolicLink()).toBe(true);
    expect(read("kept/todos.md")).not.toContain("## Flour");
    expect(statSync(path("kept/todos.md")).mode & 0o777).toBe(0o600);
  });

  it("takes a line with backticks on both sides for no fence", async () => {
    put("todos.md", "## A\n\n```npm x```\n\n## B\n\n- [ ] open\n\n```\ncode\n```\n");
    await move(["## A"]);
    expect(read("todos.md")).toBe("## B\n\n- [ ] open\n\n```\ncode\n```\n");
  });

  it("takes a closed code block whole, with the headings and boxes in it, and offers none of them", async () => {
    put("todos.md", "## A\n\n```\n## not one\n- [x] not one\n```\ntail\n## B\n");
    expect((await move()).movable!.map(({ first }) => first)).toEqual(["## A", "## B"]);
    await move(["## A"]);
    expect(read("todos.md")).toBe("## B\n");
  });

  it("never offers the file under its title", async () => {
    put("todos.md", "# T\n\n## Done\n");
    expect((await move()).movable!.map(({ first }) => first)).toEqual(["## Done"]);
  });

  it("takes nothing from a history, whatever its letters", async () => {
    put("history/2026-10.md", "## A\n");
    put("History/2026-10.md", "## A\n");
    for (const file of ["history/2026-10.md", "History/2026-10.md"]) await expect(move(["## A"], { file })).rejects.toThrow("outside its history");
  });

  it("takes nothing from the source when a month lost a piece after it was written", async () => {
    put("todos.md", TODOS);
    await expect(move(["## Ovens, 2026-10-03"], { stop: (step) => (step === "month-written" ? put("history/2026-10.md", "# History 2026-10\n") : undefined) })).rejects.toThrow("does not hold every piece");
    expect(read("todos.md")).toBe(TODOS);
  });

  it("waits for a move that holds the project", async () => {
    put("todos.md", TODOS);
    mkdirSync(path("history"), { recursive: true });
    const lock = path("history/.move.lock");
    expect(tryLock(lock, Date.now() + 60_000)).toBe(true);
    let isDone = false;
    const running = move(["## Flour"]).then(() => (isDone = true));
    await new Promise((wake) => setTimeout(wake, 150));
    expect([isDone, read("todos.md")]).toEqual([false, TODOS]);
    releaseLock(lock);
    await running;
    expect(read("todos.md")).not.toContain("## Flour");
  });

  it("leaves one line behind where another file links to a heading that went, so the link still leads somewhere", async () => {
    put("todos.md", TODOS);
    put("state/notes/a.md", "See [the parts](../../todos.md#its-parts).\n");
    await move(["## Ovens, 2026-10-03"]);
    expect(read("todos.md")).toBe(`# Todos\n\n<a id="its-parts"></a>"Its parts" moved to [history/2026-10.md](history/2026-10.md).\n${FLOUR}`);
  });

  it("searches no further than the project for links where the folder above is no workspace of the root", async () => {
    const loose = join(root, "loose", "shelf", "bakery");
    mkdirSync(loose, { recursive: true });
    writeFileSync(join(loose, "todos.md"), TODOS);
    writeFileSync(join(root, "loose", "other.md"), "[rye](shelf/bakery/todos.md#flour)\n");
    await move(["## Flour"], { projectDir: loose });
    expect(readFileSync(join(loose, "todos.md"), "utf-8")).not.toContain("<a id");
  });

  it("leaves no line where nothing links, or the link is to another file's heading", async () => {
    put("todos.md", TODOS);
    put("summary.md", "# S\n\n## Flour\n");
    put("state/notes/a.md", "See [flour](../../summary.md#flour) and [x](#flour).\n");
    await move(["## Flour"]);
    expect(read("todos.md")).not.toContain("<a id");
  });

  it("says what could move, never an item or section with something open, and marks one that waits or names a next step", async () => {
    put("todos.md", "# T\n\n## Story\n\nDone and told.\n\n## Waiting\n\nThe miller waits for the sacks.\n\n## Mixed\n\n- [x] ticked one\n- [ ] open one\n- [x] sent, next: call\n- [x] parent\n  - [ ] child\n");
    const answer = await move();
    expect(answer.movable!.map(({ first }) => first)).toEqual(["## Story", "- [x] ticked one"]);
    expect(answer.holds!.map(({ first, says }) => [first, says])).toEqual([
      ["## Waiting", ["waits for"]],
      ["- [x] sent, next: call", ["next:"]],
    ]);
    expect(history()).toBe("");
    expect(read("todos.md")).toContain("## Story");
  });

  it("refuses a file outside the project, one of its history and one that is not there", async () => {
    for (const file of ["../forge/todos.md", "history/2026-12.md", "nothing.md", "state/meta.yaml"]) {
      await expect(move(["## A"], { file })).rejects.toThrow();
    }
  });
});

const mcpRoot = join(__dirname, "..", "..");
const cli = join(mcpRoot, "dist", "cli.js");

(existsSync(join(mcpRoot, "dist", "room", "history.js")) ? describe : describe.skip)("the command", () => {
  it("moves by its name, and two at the same moment both arrive", async () => {
    writeFileSync(join(root, "workspaces", "home", "workspace.yaml"), "name: home\nsphere: home\nboundary: never-leaves\n");
    put("project.md", "# bakery\n");
    put("todos.md", TODOS);
    const { spawn } = await import("node:child_process");
    const run = (take: string) =>
      new Promise<string>((done) => {
        const child = spawn("node", [cli, "history-move", JSON.stringify({ project: "bakery", file: "todos.md", take: [take] })], { env: { ...process.env, DUNCAN_ROOT: root } });
        let out = "";
        child.stdout.on("data", (chunk) => (out += chunk));
        child.on("close", () => done(out));
      });
    const answers = await Promise.all([run("## Ovens, 2026-10-03"), run("## Flour")]);
    for (const answer of answers) expect(answer).toContain('"moved"');
    expect(read("todos.md")).toBe("# Todos\n\n");
    for (const piece of [OVENS, FLOUR]) expect(times(history(), piece)).toBe(1);
    expect(spawnSync("node", [cli, "history-move", "{}"], { env: { ...process.env, DUNCAN_ROOT: root }, encoding: "utf-8" }).status).toBe(1);
  });
});
