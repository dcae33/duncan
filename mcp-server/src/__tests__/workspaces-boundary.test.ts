import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BoundaryError, checkBoundary } from "../workspaces/boundary";
import { loadInstance, type LoadedInstance } from "../workspaces/instance";
import { UnknownWorkspaceError } from "../workspaces/resolve";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "workspaces-boundary-"));
  for (const [name, boundary] of [["work", "never-leaves"], ["life", "may-sync"]] as const) {
    await mkdir(join(root, "workspaces", name, "projects"), { recursive: true });
    await writeFile(join(root, "workspaces", name, "workspace.yaml"), `name: ${name}\nsphere: ${name}\nboundary: ${boundary}\n`, "utf-8");
  }
  await writeFile(
    join(root, "instance.yaml"),
    "version: 1\ndefault: work\nworkspaces:\n  - name: work\n    path: workspaces/work\n  - name: life\n    path: workspaces/life\n",
    "utf-8",
  );
  await mkdir(join(root, "workspaces", "work", "projects", "acme-portal"), { recursive: true });
  await mkdir(join(root, "workspaces", "work", "projects", "ledger"), { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const instance = (): LoadedInstance => loadInstance(root, "it");
const lifeFile = (path: string, text: string) =>
  mkdir(join(root, "workspaces", "life", path, ".."), { recursive: true }).then(() => writeFile(join(root, "workspaces", "life", path), text, "utf-8"));

async function denyList(yaml: string): Promise<void> {
  await mkdir(join(root, ".ai"), { recursive: true });
  await writeFile(join(root, ".ai", "deny-list.yaml"), yaml, "utf-8");
}

const DENY = ["version: 1", "patterns:", "  - name: work-domain", "    pattern: corp.example", "  - name: work-host", "    pattern: build-01", "    wholeWord: true", ""].join("\n");

describe("checkBoundary", () => {
  it("reports a clean may-sync workspace", async () => {
    await denyList(DENY);
    await lifeFile("profile.md", "# Profile\n\nI like gardening and cycling.\n");
    await lifeFile("areas/health.md", "# Health\n\nSleep, running, weekly rhythm.\n");
    const report = await checkBoundary(instance(), "life");
    expect(report).toMatchObject({ workspace: "life", ok: true, findings: [], denyList: "read", projectNames: ["acme-portal", "ledger"] });
    expect(report.filesScanned).toBeGreaterThan(0);
    expect(report.summary).toMatch(/^boundary-check life: \d+ files scanned for 2 project name\(s\) and 2 deny-list pattern\(s\), 0 findings$/);
    expect(report.notes).toEqual([]);
  });

  it("finds the name of a project of a never-leaves workspace, as a whole word, with file, line and pattern name", async () => {
    await denyList(DENY);
    await lifeFile("memory/note.md", "# Note\n\nFirst line is fine.\nTalked about the Acme-Portal rollout today.\n");
    await lifeFile("tasks.md", "# Tasks\n\nThe ledgers are not the ledger.\n");
    await lifeFile("areas/ok.md", "Nothing about the ledgerless life.\n");
    const report = await checkBoundary(instance(), "life");
    expect(report.ok).toBe(false);
    expect(report.findings).toEqual([
      { file: "memory/note.md", line: 4, pattern: "project:acme-portal", kind: "project-name" },
      { file: "tasks.md", line: 3, pattern: "project:ledger", kind: "project-name" },
    ]);
  });

  it("finds a deny-list pattern, and never prints the text that matched", async () => {
    await denyList(DENY);
    await lifeFile("inbox/forwarded.md", "Mail from jo@corp.example about the build-01 box.\nUnrelated build-011 line.\n");
    const report = await checkBoundary(instance(), "life");
    expect(report.findings).toEqual([
      { file: "inbox/forwarded.md", line: 1, pattern: "work-domain", kind: "deny-list" },
      { file: "inbox/forwarded.md", line: 1, pattern: "work-host", kind: "deny-list" },
    ]);
    expect(JSON.stringify(report)).not.toContain("jo@");
  });

  it("finds a project name in a file name", async () => {
    await denyList(DENY);
    await lifeFile("decisions/acme-portal-choice.md", "A decision.\n");
    const report = await checkBoundary(instance(), "life");
    expect(report.findings).toEqual([{ file: "decisions/acme-portal-choice.md", line: 0, pattern: "project:acme-portal", kind: "project-name" }]);
  });

  it("skips binary files and the .git folder", async () => {
    await denyList(DENY);
    await writeFile(join(root, "workspaces", "life", "photo.bin"), Buffer.from([0, 1, 2, 0x61, 0x63, 0x6d, 0x65, 0, 0]));
    await lifeFile(".git/config", "url = corp.example/acme-portal\n");
    const report = await checkBoundary(instance(), "life");
    expect(report.findings).toEqual([]);
  });

  it("does not report the built-in secret checks, which are not work data", async () => {
    await denyList(DENY);
    // Assembled here so this test file is not itself a finding of the secret scan.
    await lifeFile("tasks.md", `${["pass", "word"].join("")} = Abcdef123456\n`);
    expect((await checkBoundary(instance(), "life")).findings).toEqual([]);
  });

  it("checks only project names, and says so, when the instance has no deny-list", async () => {
    await lifeFile("tasks.md", "Review the ledger.\nWrite to jo@corp.example.\n");
    const report = await checkBoundary(instance(), "life");
    expect(report.denyList).toBe("missing");
    expect(report.findings).toEqual([{ file: "tasks.md", line: 1, pattern: "project:ledger", kind: "project-name" }]);
    expect(report.notes).toEqual(["No .ai/deny-list.yaml in this instance: only the project names of never-leaves workspaces were checked."]);
    expect(report.summary).toContain("no deny-list");
  });

  it("refuses a deny-list it cannot read, rather than passing", async () => {
    await denyList("version: 1\npatterns: nope\n");
    await expect(checkBoundary(instance(), "life")).rejects.toThrow(/Invalid \.ai\/deny-list\.yaml/);
  });

  it("refuses a never-leaves workspace as input, as pointless", async () => {
    const failure = checkBoundary(instance(), "work");
    await expect(failure).rejects.toBeInstanceOf(BoundaryError);
    await expect(failure).rejects.toThrow(/never-leaves: the boundary check is for workspaces that may leave the machine/);
  });

  it("refuses an unknown workspace, and the only workspace of a legacy root", async () => {
    await expect(checkBoundary(instance(), "play")).rejects.toBeInstanceOf(UnknownWorkspaceError);
    await rm(join(root, "instance.yaml"));
    await expect(checkBoundary(loadInstance(root, "it"), "main")).rejects.toBeInstanceOf(BoundaryError);
  });
});
