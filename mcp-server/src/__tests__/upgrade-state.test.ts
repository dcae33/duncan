import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InstanceError, loadInstance } from "../workspaces/instance";
import { BASELINE_ENGINE_VERSION, readEngineState, recordMigration, writeEngineState } from "../upgrade/state";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "upgrade-state-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const INSTANCE = `# The instance file
version: 1
default: work
workspaces:
  - name: work
    path: workspaces/work # the main one
`;

async function writeInstance(text: string): Promise<void> {
  await writeFile(join(root, "instance.yaml"), text, "utf-8");
}

async function mountWork(): Promise<void> {
  await mkdir(join(root, "workspaces", "work"), { recursive: true });
  await writeFile(join(root, "workspaces", "work", "workspace.yaml"), "name: work\nsphere: work\nboundary: never-leaves\n", "utf-8");
}

describe("readEngineState", () => {
  it("reads a legacy install with no instance.yaml as 0.9.0 with nothing applied", () => {
    expect(readEngineState(root)).toEqual({ version: "0.9.0", migrations: [] });
    expect(BASELINE_ENGINE_VERSION).toBe("0.9.0");
  });

  it("reads an instance with no engine block as 0.9.0 with nothing applied", async () => {
    await writeInstance(INSTANCE);
    expect(readEngineState(root)).toEqual({ version: "0.9.0", migrations: [] });
  });

  it("reads a recorded version and the applied ids in order", async () => {
    await writeInstance(`${INSTANCE}engine:\n  version: 1.0.0\n  migrations:\n    - 001-a\n    - 002-b\n`);
    expect(readEngineState(root)).toEqual({ version: "1.0.0", migrations: ["001-a", "002-b"] });
  });

  it("fills the missing half of a partial engine block with its default", async () => {
    await writeInstance(`${INSTANCE}engine:\n  version: 1.1.0\n`);
    expect(readEngineState(root)).toEqual({ version: "1.1.0", migrations: [] });
    await writeInstance(`${INSTANCE}engine:\n  migrations: [001-a]\n`);
    expect(readEngineState(root)).toEqual({ version: "0.9.0", migrations: ["001-a"] });
  });

  it("refuses an invalid instance.yaml instead of reading it as the baseline", async () => {
    await writeInstance("version: 1\ndefault: x\nworkspaces: []\n");
    expect(() => readEngineState(root)).toThrow(InstanceError);
  });
});

describe("writeEngineState", () => {
  it("adds the engine block and keeps every other field, comment and the order", async () => {
    await writeInstance(INSTANCE);
    writeEngineState(root, { version: "1.0.0", migrations: ["001-a"] });
    const text = await readFile(join(root, "instance.yaml"), "utf-8");
    expect(text.startsWith(INSTANCE)).toBe(true);
    expect(text).toContain("# The instance file");
    expect(text).toContain("# the main one");
    expect(text.indexOf("workspaces:")).toBeLessThan(text.indexOf("engine:"));
    expect(readEngineState(root)).toEqual({ version: "1.0.0", migrations: ["001-a"] });
  });

  it("updates an existing block in place without moving it", async () => {
    await writeInstance(`${INSTANCE}engine:\n  version: 1.0.0\n  migrations:\n    - 001-a\n`);
    writeEngineState(root, { version: "1.1.0", migrations: ["001-a", "002-b"] });
    const text = await readFile(join(root, "instance.yaml"), "utf-8");
    expect(text.startsWith(INSTANCE)).toBe(true);
    expect(readEngineState(root)).toEqual({ version: "1.1.0", migrations: ["001-a", "002-b"] });
    expect(text.match(/engine:/g)).toHaveLength(1);
  });

  it("leaves the file byte for byte alone when nothing changes", async () => {
    const text = `${INSTANCE}engine:\n  version: 1.0.0\n  migrations:\n    - 001-a\n`;
    await writeInstance(text);
    writeEngineState(root, { version: "1.0.0", migrations: ["001-a"] });
    expect(await readFile(join(root, "instance.yaml"), "utf-8")).toBe(text);
  });

  it("writes a file the instance loader still accepts", async () => {
    await mountWork();
    await writeInstance(INSTANCE);
    writeEngineState(root, { version: "1.0.0", migrations: ["001-a"] });
    const loaded = loadInstance(root, "it");
    expect(loaded.default).toBe("work");
    expect(loaded.engine).toEqual({ version: "1.0.0", migrations: ["001-a"] });
  });

  it("refuses to create instance.yaml for a legacy install", () => {
    expect(() => writeEngineState(root, { version: "1.0.0", migrations: [] })).toThrow(/does not exist/);
  });

  it("refuses to write over an invalid instance.yaml", async () => {
    await writeInstance("version: 1\ndefault: nowhere\nworkspaces:\n  - name: work\n    path: workspaces/work\n");
    expect(() => writeEngineState(root, { version: "1.0.0", migrations: [] })).toThrow(InstanceError);
  });
});

describe("recordMigration", () => {
  it("appends an id once and keeps the recorded version", async () => {
    await writeInstance(`${INSTANCE}engine:\n  version: 0.9.0\n`);
    expect(recordMigration(root, "001-a")).toEqual({ version: "0.9.0", migrations: ["001-a"] });
    expect(recordMigration(root, "001-a")).toEqual({ version: "0.9.0", migrations: ["001-a"] });
    expect(recordMigration(root, "002-b").migrations).toEqual(["001-a", "002-b"]);
  });
});
