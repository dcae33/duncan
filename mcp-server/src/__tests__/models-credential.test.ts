import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CredentialError, hideCredential, readCredential } from "../models/credential";

const SECRET = "invented-secret";

let base: string;
let root: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "models-credential-"));
  root = join(base, "install");
  mkdirSync(join(root, "workspaces", "work"), { recursive: true });
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

function file(content: string, mode = 0o600, folder = base): string {
  const path = join(folder, "credential");
  writeFileSync(path, content);
  chmodSync(path, mode);
  return path;
}

const read = (path: string) => readCredential(path, [root, join(root, "workspaces", "work")]);

function refusalOf(path: string): string {
  try {
    read(path);
  } catch (error) {
    expect(error).toBeInstanceOf(CredentialError);
    const { message } = error as Error;
    expect(message).toContain(path);
    expect(message).not.toContain(SECRET);
    return message;
  }
  throw new Error("the file was not refused");
}

describe("reading the credential", () => {
  it("gives the one line of a file only its owner reads, without the line end", () => {
    for (const content of [SECRET, `${SECRET}\n`, `${SECRET}\r\n`]) {
      const path = file(content);
      expect(read(path)).toEqual({ value: SECRET, realPath: realpathSync(path) });
    }
    expect(read(file(SECRET, 0o400)).value).toBe(SECRET);
  });

  it("follows a link to a good file outside", () => {
    const path = file(SECRET);
    symlinkSync(path, join(base, "link"));
    expect(read(join(base, "link"))).toEqual({ value: SECRET, realPath: realpathSync(path) });
  });

  it("refuses a file that does not exist, and a folder", () => {
    expect(refusalOf(join(base, "nowhere"))).toContain("does not exist");
    mkdirSync(join(base, "folder"), { mode: 0o700 });
    expect(refusalOf(join(base, "folder"))).toContain("is not a file");
  });

  it.each([0o640, 0o604, 0o620, 0o602, 0o666])("refuses a file with the mode %o", (mode) => {
    expect(refusalOf(file(SECRET, mode))).toContain("another user of this machine");
  });

  it("refuses a file inside the install or a workspace, and a link that leads there", () => {
    expect(refusalOf(file(SECRET, 0o600, root))).toContain("inside the install");
    const inWorkspace = file(SECRET, 0o600, join(root, "workspaces", "work"));
    expect(refusalOf(inWorkspace)).toContain("inside the install");
    symlinkSync(inWorkspace, join(base, "link"));
    expect(refusalOf(join(base, "link"))).toContain("inside the install");
  });

  it("refuses a file in a workspace that is itself a link to a folder outside the install", () => {
    const elsewhere = join(base, "elsewhere");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(root, "workspaces", "linked"));
    const path = file(SECRET, 0o600, elsewhere);
    expect(() => readCredential(path, [root, join(root, "workspaces", "linked")])).toThrow("inside the install");
  });

  it("refuses an empty file, and one with more than one line", () => {
    expect(refusalOf(file(""))).toContain("is empty");
    expect(refusalOf(file(" \n"))).toContain("is empty");
    expect(refusalOf(file(`${SECRET}\n${SECRET}\n`))).toContain("more than one line");
  });
});

describe("hiding the credential", () => {
  it("replaces it everywhere in a text", () => {
    expect(hideCredential(`bad key ${SECRET}, again ${SECRET}`, SECRET)).toBe("bad key [credential], again [credential]");
    expect(hideCredential("nothing here", SECRET)).toBe("nothing here");
  });

  it("replaces it where JSON spells it with escapes", () => {
    const odd = 'a"b\\c';
    const hidden = hideCredential(JSON.stringify({ error: `key ${odd}` }), odd);
    expect(JSON.parse(hidden)).toEqual({ error: "key [credential]" });
  });
});
