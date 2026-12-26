import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProgramProblem, readProgramPass } from "../host/program";
import { resolveHostProgram } from "../workspaces/part-settings";

const PASS = "Kq7#vZ2m!Rt9xLp4Wd8sHf3nGb6cJy1aUe5o";

let folder: string;
let install: string;
let workspace: string;
let outside: string[];

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "host-program-"));
  install = join(folder, "install");
  workspace = join(folder, "elsewhere", "workspace");
  mkdirSync(install);
  mkdirSync(workspace, { recursive: true });
  outside = [install, workspace];
});
afterAll(() => rm(folder, { recursive: true, force: true }));

const fileWith = (content: string, path = join(folder, "pass"), mode = 0o600): string => {
  rmSync(path, { force: true });
  writeFileSync(path, content);
  chmodSync(path, mode);
  return path;
};
const faultOf = (passFile: string): string => {
  try {
    readProgramPass({ passFile }, outside);
  } catch (error) {
    expect(error).toBeInstanceOf(ProgramProblem);
    return (error as Error).message;
  }
  return "none";
};
/** The whole sentence, so that none can carry a sign of the file. */
const sentence = (path: string, why: string): string => `The pass file ${path} ${why}.`;
const OPEN = "may be read or written by another user of this machine; make it yours alone with chmod 600";
const INSIDE = "is inside the install or a workspace; keep it outside both";

describe("the setting", () => {
  it.each([undefined, null])("that is %s is the host of today", (value) => {
    expect(resolveHostProgram(value, undefined)).toEqual({});
    expect(resolveHostProgram(value, { name: "duncan.test" })).toEqual({});
  });

  it("is read when it names the pass file by its full path", () => {
    expect(resolveHostProgram({ passFile: "/etc/x/pass" }, undefined)).toEqual({ setting: { passFile: "/etc/x/pass" } });
  });

  it.each([
    ["is a text", "/etc/x/pass", "is not an object"],
    ["is true", true, "is not an object"],
    ["is false", false, "is not an object"],
    ["is a list", ["/etc/x/pass"], "is not an object"],
    ["is empty", {}, "needs the pass file by its full path"],
    ["names no full path", { passFile: "pass" }, "needs the pass file by its full path"],
    ["names a path from the home folder", { passFile: "~/pass" }, "needs the pass file by its full path"],
    ["names no text", { passFile: 7 }, "needs the pass file by its full path"],
    ["has an entry nothing reads", { passFile: "/etc/x/pass", pass: "x" }, "has the entry pass, which nothing reads"],
  ])("that %s is a problem, never a host of today", (_what, value, said) => {
    expect(resolveHostProgram(value, undefined)).toEqual({ problem: `hostProgram in config.json ${said}. It names "passFile", the file that holds the pass of the program that runs the host, by its full path.` });
  });

  it("takes the two entries of the line and the number beside them", () => {
    const line = { passFile: "/etc/x/pass", atOncePerName: 1, waitingHoldsNoPlace: true, waitingAtMost: 3 };
    expect(resolveHostProgram(line, undefined)).toEqual({ setting: line });
    expect(resolveHostProgram({ passFile: "/etc/x/pass", waitingHoldsNoPlace: false }, undefined)).toEqual({ setting: { passFile: "/etc/x/pass", waitingHoldsNoPlace: false } });
  });

  const atOncePerName = "has atOncePerName, which must be a whole number of at least 1: the most sessions of one name that work at once";
  const atMost = "has waitingAtMost, which must be a whole number of at least 1";
  const alone = "has waitingAtMost, which only counts where waitingHoldsNoPlace is true";
  it.each([
    ["no session of a name", { atOncePerName: 0 }, atOncePerName],
    ["a part of a session", { atOncePerName: 1.5 }, atOncePerName],
    ["a number as text", { atOncePerName: "2" }, atOncePerName],
    ["a word for yes", { waitingHoldsNoPlace: "yes" }, "has waitingHoldsNoPlace, which must be true or false"],
    ["no waiting one", { waitingHoldsNoPlace: true, waitingAtMost: 0 }, atMost],
    ["a number of waiting ones as text", { waitingHoldsNoPlace: true, waitingAtMost: "5" }, atMost],
    ["the number alone", { waitingAtMost: 5 }, alone],
    ["the number beside a no", { waitingHoldsNoPlace: false, waitingAtMost: 5 }, alone],
  ])("that holds %s is a problem said in words", (_what, entries, said) => {
    expect(resolveHostProgram({ passFile: "/etc/x/pass", ...entries }, undefined)).toEqual({ problem: `hostProgram in config.json ${said}.` });
  });

  it.each([
    ["a network in order", { name: "duncan.test", address: "127.0.0.1", port: 7443, certificateFile: "/a", keyFile: "/b" }],
    ["a network that is wrong", "yes"],
  ])("beside %s is a problem", (_what, network) => {
    expect(resolveHostProgram({ passFile: "/etc/x/pass" }, network)).toEqual({ problem: "hostProgram and hostNetwork are both set in config.json: a host a program runs is for this machine alone, so take one of the two out." });
  });
});

describe("the pass file", () => {
  it.each([
    ["alone", PASS],
    ["with a newline", `${PASS}\n`],
    ["with the newline of another system", `${PASS}\r\n`],
  ])("is read when its line stands %s", (_how, content) => {
    expect(readProgramPass({ passFile: fileWith(content) }, outside)).toBe(PASS);
  });

  it.each([32, 512])("is read at %i signs", (length) => {
    expect(readProgramPass({ passFile: fileWith("a".repeat(length)) }, outside)).toHaveLength(length);
  });

  it("is read through a link that leads outside", () => {
    const link = join(folder, "good-link");
    symlinkSync(fileWith(PASS), link);
    expect(readProgramPass({ passFile: link }, outside)).toBe(PASS);
  });

  it("that is missing is refused", () => {
    const path = join(folder, "none");
    expect(faultOf(path)).toBe(sentence(path, "does not exist"));
  });

  it("that is a named pipe is refused, and not waited for", () => {
    const path = join(folder, "a-pipe");
    expect(spawnSync("mkfifo", ["-m", "600", path]).status).toBe(0);
    expect(faultOf(path)).toBe(sentence(path, "is not a file"));
  });

  it("that is a folder is refused", () => {
    const path = join(folder, "a-folder");
    mkdirSync(path, { mode: 0o700 });
    expect(faultOf(path)).toBe(sentence(path, "is not a file"));
  });

  it.each([0o640, 0o604, 0o620, 0o602])("of mode %s that others may read or write is refused", (mode) => {
    const path = fileWith(PASS, join(folder, "open"), mode);
    expect(faultOf(path)).toBe(sentence(path, OPEN));
  });

  it("of another account is refused in the same words", () => {
    const path = fileWith(PASS);
    const account = jest.spyOn(process, "getuid").mockReturnValue((process.getuid?.() ?? 0) + 1);
    try {
      expect(faultOf(path)).toBe(sentence(path, OPEN));
    } finally {
      account.mockRestore();
    }
  });

  it.each([
    ["the install", () => install],
    ["a workspace", () => workspace],
  ])("inside %s is refused, also when a link leads there", (_where, inside) => {
    const path = fileWith(PASS, join(inside(), "pass"));
    expect(faultOf(path)).toBe(sentence(path, INSIDE));
    const link = join(folder, "link-inside");
    rmSync(link, { force: true });
    symlinkSync(path, link);
    expect(faultOf(link)).toBe(sentence(link, INSIDE));
  });

  it.each([
    ["the install", () => install],
    ["a workspace", () => workspace],
  ])("whose path lies inside %s and leads outside is refused", (_where, inside) => {
    const real = fileWith(PASS, join(folder, "apart"));
    const link = join(inside(), "link-outside");
    rmSync(link, { force: true });
    symlinkSync(real, link);
    expect(faultOf(link)).toBe(sentence(link, INSIDE));
    // A link to the link, and a folder on the way that is a link inside.
    const before = join(folder, "before");
    rmSync(before, { force: true });
    symlinkSync(link, before);
    expect(faultOf(before)).toBe(sentence(before, INSIDE));
    const way = join(inside(), "way");
    rmSync(way, { force: true });
    symlinkSync(folder, way);
    expect(faultOf(join(way, "apart"))).toBe(sentence(join(way, "apart"), INSIDE));
    const around = join(folder, "around");
    rmSync(around, { force: true });
    symlinkSync(way, around);
    expect(faultOf(join(around, "apart"))).toBe(sentence(join(around, "apart"), INSIDE));
  });

  it.each([
    ["holds nothing", "", "is empty"],
    ["holds a newline alone", "\n", "is empty"],
    ["holds spaces alone", " ".repeat(40), "is empty"],
    ["holds two lines", `${PASS}\n${PASS}\n`, "holds more than one line"],
    ["ends in an empty line", `${PASS}\n\n`, "holds more than one line"],
    ["is split by a carriage return", `${PASS}\r${PASS}`, "holds more than one line"],
    ["is too short", PASS.slice(0, 31), "holds fewer than 32 signs"],
    ["is too long", "a".repeat(513), "holds more than 512 signs"],
    ["holds a space", `${PASS} ${PASS}`, "holds a space or a sign that is not visible ASCII"],
    ["ends in a space", `${PASS} \n`, "holds a space or a sign that is not visible ASCII"],
    ["holds a tab", `${PASS}\t${PASS}`, "holds a space or a sign that is not visible ASCII"],
    ["holds a zero sign", `${PASS}\0`, "holds a space or a sign that is not visible ASCII"],
    ["holds the sign of deletion", `${PASS}\x7f`, "holds a space or a sign that is not visible ASCII"],
    ["holds a letter outside ASCII", `${PASS}é`, "holds a space or a sign that is not visible ASCII"],
    ["starts with the mark of byte order", `\ufeff${PASS}`, "holds a space or a sign that is not visible ASCII"],
  ])("that %s is refused without a part of it", (_what, content, why) => {
    const path = fileWith(content);
    expect(faultOf(path)).toBe(sentence(path, why));
  });
});
