import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkFolder, FILE_STEPS, formFile, listForms, writeForm } from "../hand-over/place";
import { parseHandOverSetting, readHandOverSetting } from "../hand-over/settings";
import { builtCommand } from "./helpers/built-command";

let root: string;
let shared: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "hand-over-place-")));
  shared = join(root, "shared");
  mkdirSync(shared);
  chmodSync(shared, 0o770);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const everything = (folder: string): string[] => readdirSync(folder, { recursive: true }).map(String).sort();

describe("the setting", () => {
  const setting = { name: "Ada", receivers: [{ name: "Grace", folder: "/srv/to-grace" }], takesFrom: [{ name: "Grace", folder: "/srv/from-grace" }] };

  it("is read from config.json at the root, a receiver not being the person's own unless it says so", () => {
    writeFileSync(join(root, "config.json"), JSON.stringify({ handOver: setting }));
    expect(readHandOverSetting(root)).toEqual({ ...setting, receivers: [{ ...setting.receivers[0], own: false }] });
  });

  it("is asked for where there is none, with what to write", () => {
    expect(() => readHandOverSetting(root)).toThrow(/has no handOver.*"receivers"/);
  });

  it.each([
    ["an unknown key", { ...setting, port: 1 }, /port/],
    ["an unknown key of a receiver", { ...setting, receivers: [{ name: "Grace", folder: "/a", url: "x" }] }, /url/],
    ["two receivers of one name", { ...setting, receivers: [{ name: "Grace", folder: "/a" }, { name: "Grace", folder: "/b" }] }, /two entries are named Grace/],
    ["two sources of one name", { ...setting, takesFrom: [{ name: "Grace", folder: "/a" }, { name: "Grace", folder: "/b" }] }, /takesFrom: two entries/],
    ["a path that does not begin at the root", { ...setting, receivers: [{ name: "Grace", folder: "shared/grace" }] }, /from the root of the file system/],
    ["no name of the asker", { receivers: [] }, /the name others know you by/],
    ["an empty name of the asker", { name: " " }, /the name others know you by/],
    ["one folder for both directions", { ...setting, takesFrom: [{ name: "Grace", folder: "/srv/to-grace/" }] }, /one direction/],
  ])("is refused with %s", (_case, value, reason) => {
    expect(() => parseHandOverSetting(value)).toThrow(reason);
    expect(() => parseHandOverSetting(value)).toThrow(/Write it as/);
  });
});

describe("the folder", () => {
  const refused = (folder: string, reason: RegExp): void => {
    expect(() => checkFolder(folder)).toThrow(reason);
    expect(() => writeForm(folder, "requests", "a1", "{}\n")).toThrow(reason);
  };

  it("is taken when its owner and group alone reach it", () => {
    expect(checkFolder(shared)).toEqual({});
  });

  it("is refused when it is not there or is no folder", () => {
    refused(join(root, "none"), /not there/);
    writeFileSync(join(root, "file"), "");
    refused(join(root, "file"), /not a folder/);
    expect(existsSync(join(root, "none"))).toBe(false);
  });

  it("is refused when it is a link or lies behind one, with the real path, and nothing is written on either side", () => {
    symlinkSync(shared, join(root, "link"));
    refused(join(root, "link"), new RegExp(`a link.*${shared}`));
    mkdirSync(join(shared, "inner"), { mode: 0o770 });
    refused(join(root, "link", "inner"), /lies behind one/);
    expect(everything(shared)).toEqual(["inner"]);
  });

  it.each(["requests", "results"])("is refused when %s in it is a link, and nothing is written where it leads", (side) => {
    const elsewhere = join(root, "elsewhere");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(shared, side));
    refused(shared, /a link or no folder/);
    expect(everything(elsewhere)).toEqual([]);
    expect(everything(shared)).toEqual([side]);
  });

  it.each([0o774, 0o772, 0o771])("is refused when others reach it (%s)", (mode) => {
    chmodSync(shared, mode);
    refused(shared, /chmod o-rwx/);
    expect(everything(shared)).toEqual([]);
  });

  it("is refused when others reach a part of it", () => {
    mkdirSync(join(shared, "results"));
    chmodSync(join(shared, "results"), 0o775);
    refused(shared, /results/);
  });

  it("cannot be checked for others on Windows, and the answer says so", () => {
    chmodSync(shared, 0o777);
    expect(checkFolder(shared, "win32").note).toMatch(/cannot be checked/);
  });
});

describe("the writing", () => {
  const text = `{"version":1}\n`;

  it("writes a whole file that the group may read and others not, whatever the umask", () => {
    const before = process.umask(0o077);
    try {
      expect(writeForm(shared, "requests", "a1", text)).toBe("written");
    } finally {
      process.umask(before);
    }
    expect(readFileSync(formFile(shared, "requests", "a1"), "utf-8")).toBe(text);
    expect(statSync(formFile(shared, "requests", "a1")).mode & 0o777).toBe(0o640);
    expect(statSync(join(shared, "requests")).mode & 0o777).toBe(0o770);
    expect(readdirSync(join(shared, "requests"))).toEqual(["a1.json"]);
    expect(listForms(shared, "requests")).toEqual(["a1"]);
    expect(listForms(shared, "results")).toEqual([]);
  });

  it("counts the same bytes as handed over and leaves other bytes as they are", () => {
    writeForm(shared, "results", "a1", text);
    expect(writeForm(shared, "results", "a1", text)).toBe("there");
    expect(() => writeForm(shared, "results", "a1", "other\n")).toThrow(/holds something else/);
    expect(readFileSync(formFile(shared, "results", "a1"), "utf-8")).toBe(text);
    expect(readdirSync(join(shared, "results"))).toEqual(["a1.json"]);
  });

  it("clears what a stopped write of the same request left, and no other", () => {
    mkdirSync(join(shared, "requests"), { mode: 0o770 });
    writeFileSync(join(shared, "requests", ".a1.0000.part"), "half");
    writeFileSync(join(shared, "requests", ".b2.0000.part"), "half");
    expect(listForms(shared, "requests")).toEqual([]);
    writeForm(shared, "requests", "a1", text);
    expect(readdirSync(join(shared, "requests")).sort()).toEqual([".b2.0000.part", "a1.json"]);
  });

  it("is refused on a file system without hard links, and leaves nothing", () => {
    const link = (): never => {
      throw Object.assign(new Error("no"), { code: "EPERM" });
    };
    expect(() => writeForm(shared, "requests", "a1", text, { ...FILE_STEPS, link })).toThrow(/hard links/);
    expect(readdirSync(join(shared, "requests"))).toEqual([]);
  });

  /** A process of its own writes, and ends itself with a kill signal after one step, so that no clean-up runs. */
  function writeAndStop(after: number): NodeJS.Signals | null {
    const place = join(builtCommand(), "..", "hand-over", "place.js");
    const script = `
      const { writeForm, FILE_STEPS } = await import(${JSON.stringify(place)});
      let done = 0;
      const stopping = Object.fromEntries(Object.entries(FILE_STEPS).map(([name, step]) => [name, (...given) => {
        const answer = step(...given);
        if (++done === ${after}) process.kill(process.pid, "SIGKILL");
        return answer;
      }]));
      writeForm(${JSON.stringify(shared)}, "requests", "a1", ${JSON.stringify(text)}, stopping);
    `;
    const ran = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf-8", timeout: 20_000 });
    if (ran.signal === null) expect([ran.status, ran.stderr]).toEqual([0, ""]);
    return ran.signal;
  }

  // open, write, closeToOthers, flush, close, link, remove
  it.each([1, 2, 3, 4, 5, 6, 7])("leaves no half request when it is stopped after step %i, and a second run ends it", (after) => {
    expect(writeAndStop(after)).toBe("SIGKILL");
    expect(listForms(shared, "requests")).toEqual(after >= 6 ? ["a1"] : []);
    if (after >= 6) expect(readFileSync(formFile(shared, "requests", "a1"), "utf-8")).toBe(text);
    expect(writeForm(shared, "requests", "a1", text)).toBe(after >= 6 ? "there" : "written");
    expect(readdirSync(join(shared, "requests"))).toEqual(["a1.json"]);
    expect(readFileSync(formFile(shared, "requests", "a1"), "utf-8")).toBe(text);
  });
});
