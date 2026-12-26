import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeRequest } from "../hand-over/forms";
import { TABLES_FOLDER } from "../hand-over/table";
import { MEMORY_RULE } from "../rules/memory-guard";
import { duncan, handOverRoot, makeAndKeep, makeInstall, NOT_ASKED, PROJECT_DIR, put, sharedFolder, shellLine, type Ran } from "./helpers/hand-over-fixture";
import { installEngineFolder } from "./helpers/hook-fixture";

const PROPOSALS = "assistant/rules/proposals";
const SETTINGS = "rules-settings.yaml";

let root: string;
let state: string;
let hooks: string;
let grace: string;
let robin: string;
let own: string;
let fromSam: string;
let remove: () => void;

const mark = (workspace: string, lines: string): void => put(join(root, "workspaces", workspace, "workspace.yaml"), `name: ${workspace}\nsphere: ${workspace}\n${lines}`);

function writeSetting(graceFolder: string = grace): void {
  const receivers = [{ name: "Grace", folder: graceFolder }, { name: "Robin", folder: robin }, { name: "laptop", folder: own, own: true }];
  put(join(root, "config.json"), `${JSON.stringify({ handOver: { name: "Sam", receivers, takesFrom: [{ name: "Ada", folder: fromSam }] } })}\n`);
}

beforeEach(() => {
  ({ root, remove } = handOverRoot());
  state = mkdtempSync(join(tmpdir(), "hand-over-allowed-state-"));
  [grace, robin, own, fromSam] = ["grace", "robin", "own", "from-ada"].map((name) => sharedFolder(join(root, "shared", name)));
  makeInstall(root, { setting: {}, boundary: "never-leaves" });
  put(join(root, "instance.yaml"), "version: 1\ndefault: work\nworkspaces:\n  - name: work\n    path: workspaces/work\n  - name: life\n    path: workspaces/life\n  - name: open\n    path: workspaces/open\nengine:\n  version: 1.0.0\n");
  mark("life", "boundary: never-leaves\n");
  mark("open", "boundary: may-sync\n");
  put(join(root, "workspaces", "life", "projects", "garden", "project.md"), "# garden\n");
  put(join(root, "workspaces", "open", "projects", "shop", "project.md"), "# shop\n");
  writeSetting();
  put(join(fromSam, "requests", "a1.json"), writeRequest({ version: 1, id: "a1", asker: "Ada", at: "2026-03-04T10:00:00Z", wanted: "Why?", done: "A reason.", pieces: [], allowed: "answer-only" }));
  sharedFolder(join(fromSam, "requests"));
  hooks = installEngineFolder(root);
  cpSync(join(__dirname, "..", "..", "..", "domains", "it", "rules"), join(root, "engine", "1.0.0", "domains", "it", "rules"), { recursive: true });
});
afterEach(() => {
  remove();
  rmSync(state, { recursive: true, force: true });
});

const request = (more: Record<string, unknown> = {}) => ({ receiver: "Grace", project: "orders", wanted: "Why does it fail?", done: "A reason.", allowed: "answer-only", ...more });
const answer = { from: "Ada", id: "a1", project: "orders", outcome: "done", text: "A reason." };

const made = (ran: Ran): { name: string; mark: string; text: string; keep: string } => {
  expect([ran.status, ran.stderr]).toEqual([0, ""]);
  return JSON.parse(ran.stdout);
};
const change = (action: string, workspace: string, receiver: string) => made(duncan(root, "proposal-save", { kind: "hand-over-allowance", input: { action, workspace, receiver } }));
const keep = (saved: { name: string; mark: string }) => duncan(root, "keep", { name: saved.name, mark: saved.mark, approved: true });
const allow = (workspace: string, receiver: string): void => expect(keep(change("allow", workspace, receiver)).status).toBe(0);

const under = (folder: string): string[] => (existsSync(folder) ? readdirSync(folder, { recursive: true }).map(String).sort() : []);
const stateNow = () => ({ proposals: under(join(root, PROPOSALS)), tables: under(join(root, TABLES_FOLDER)), shared: under(join(root, "shared")) });

function refused(command: "hand-over" | "hand-over-answer", input: object, reason: RegExp): void {
  const before = stateNow();
  const ran = duncan(root, command, input);
  expect([ran.status, ran.stderr]).toEqual([1, expect.stringMatching(reason)]);
  expect(stateNow()).toEqual(before);
}

function hook(tool: string, input: Record<string, unknown>): { decision: string; said: string } {
  const ran = spawnSync("bash", [join(hooks, "rules-guard.sh")], {
    input: JSON.stringify({ session_id: "session-1", cwd: root, hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: "toolu_1" }),
    encoding: "utf-8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: root, TMPDIR: state },
    timeout: 30_000,
  });
  expect(ran.status).toBe(0);
  if (ran.stdout === "") return { decision: "allow", said: "" };
  const held = (JSON.parse(ran.stdout) as { hookSpecificOutput: { permissionDecision?: string; permissionDecisionReason?: string } }).hookSpecificOutput;
  return { decision: held.permissionDecision ?? "allow", said: held.permissionDecisionReason ?? "" };
}

describe("without the allowance", () => {
  it("a request and a result are refused with the workspace, the receiver and the command that proposes it, and nothing is written", () => {
    refused("hand-over", request(), /work is marked never-leaves.*Grace is not allowed.*proposal-save.*hand-over-allowance/);
    refused("hand-over-answer", answer, /work is marked never-leaves.*Ada is not allowed/);
    refused("hand-over", request({ receiver: "laptop" }), /laptop is not allowed/);
  });

  it.each([
    ["missing", ""],
    ["no known word", "boundary: perhaps\n"],
  ])("a workspace whose mark is %s hands over nothing", (_what, lines) => {
    allow("work", "Robin");
    mark("work", lines);
    refused("hand-over", request(), /boundary|never-leaves/);
  });

  it("a workspace that may sync needs nothing", () => {
    expect(made(duncan(root, "hand-over", request({ project: "shop" }))).text).not.toContain("never-leaves");
  });

  it("a piece from a workspace that never leaves stops a request of one that may sync, until that one allows the receiver", () => {
    const pieces = [{ text: "from the garden", source: "workspaces/life/projects/garden/project.md", writtenBy: "asker" }];
    refused("hand-over", request({ project: "shop", pieces }), /life is marked never-leaves/);
    allow("life", "Grace");
    expect(made(duncan(root, "hand-over", request({ project: "shop", pieces }))).text).toContain("comes from the workspace life, which is marked never-leaves");
  });
});

describe("an allowance", () => {
  it("holds for its receiver, its workspace and its folder alone, and takes away no question", () => {
    const proposed = change("allow", "work", "Grace");
    expect(proposed.text).toContain(`may then be handed to Grace in the folder ${grace}, each time with your yes`);
    keep(proposed);
    refused("hand-over", request({ receiver: "Robin" }), /Robin is not allowed/);
    refused("hand-over", request({ project: "garden" }), /life is marked never-leaves/);

    const handed = made(duncan(root, "hand-over", request()));
    expect(handed.text).toContain("comes from the workspace work, which is marked never-leaves");
    const asked = hook("Bash", { command: handed.keep });
    expect([asked.decision, asked.said]).toEqual(["ask", expect.stringContaining("The file, whole:")]);
    expect(keep(handed).status).toBe(0);
    expect(under(join(grace, "requests"))).toHaveLength(1);

    writeSetting(sharedFolder(join(root, "shared", "elsewhere")));
    refused("hand-over", request(), /Grace is not allowed for it in the folder .*elsewhere/);
  });

  it("is allowed for a result to the asker", () => {
    allow("work", "Ada");
    const result = made(duncan(root, "hand-over-answer", answer));
    expect(result.text).toContain("never-leaves");
    expect(keep(result).status).toBe(0);
  });

  it("taken back between the question and the keeping stops it", () => {
    allow("work", "Grace");
    const handed = made(duncan(root, "hand-over", request()));
    expect(hook("Bash", { command: handed.keep }).decision).toBe("ask");
    expect(keep(change("take-back", "work", "Grace")).status).toBe(0);
    const ran = keep(handed);
    expect([ran.status, ran.stderr]).toEqual([1, expect.stringContaining("Grace is not allowed")]);
    expect(under(join(grace, "requests"))).toEqual([]);
  });

  it("is written beside the rules that are off, which rules-set keeps", () => {
    put(join(root, SETTINGS), "# mine\noff: [git-is-the-persons]\n");
    allow("work", "Grace");
    const set = duncan(root, "rules-set", { action: "off", rule: MEMORY_RULE });
    expect([set.status, set.stderr]).toEqual([0, ""]);
    const written = readFileSync(join(root, SETTINGS), "utf-8");
    expect(written).toContain("# mine");
    expect(written).toContain("git-is-the-persons");
    expect(written).toContain("receiver: Grace");
    expect(made(duncan(root, "hand-over", request())).text).toContain("never-leaves");
  });

  it("names a workspace and a receiver that exist, and no folder an agent says", () => {
    for (const input of [{ action: "allow", workspace: "none", receiver: "Grace" }, { action: "allow", workspace: "work", receiver: "Nobody" }, { action: "allow", workspace: "work", receiver: "Grace", folders: ["/tmp"] }]) {
      expect(duncan(root, "proposal-save", { kind: "hand-over-allowance", input }).status).toBe(1);
    }
    expect(under(join(root, PROPOSALS))).toEqual([]);
  });
});

describe("no step of an agent sets it by itself", () => {
  it.each([SETTINGS, "workspaces/work/workspace.yaml"])("refuses a write of %s by a file tool and by a shell line", (file) => {
    expect(hook("Write", { file_path: join(root, file), content: "x" }).decision).toBe("deny");
    expect(hook("Edit", { file_path: file, old_string: "a", new_string: "b" }).decision).toBe("deny");
    expect(hook("Bash", { command: `echo "boundary: may-sync" >> ${file}` }).decision).toBe("deny");
    expect(hook("Bash", { command: `cat ${file}` }).decision).toBe("allow");
  });

  it("asks about a plain keep of the allowance, with the rule on the memory off too, and refuses it through heavy-run", () => {
    const proposed = change("allow", "work", "Grace");
    const wrapped = `./duncan heavy-run '${JSON.stringify({ command: ["./duncan", "keep", JSON.stringify({ name: proposed.name, mark: proposed.mark, approved: true })] })}'`;
    for (const off of ["[]", `[${MEMORY_RULE}]`]) {
      put(join(root, SETTINGS), `off: ${off}\n`);
      const asked = hook("Bash", { command: proposed.keep });
      expect([asked.decision, asked.said]).toEqual(["ask", expect.stringContaining("may then be handed to Grace")]);
      expect(hook("Bash", { command: wrapped }).decision).toBe("deny");
    }
  });
});

describe("an allowance that nobody was asked about", () => {
  const input = { kind: "hand-over-allowance", input: { action: "allow", workspace: "work", receiver: "Grace" } };
  const isAllowed = (): boolean => existsSync(join(root, SETTINGS));

  it("is not set by one line that saves and keeps it, also after a question answered with no", () => {
    const run = (): void => {
      for (const line of makeAndKeep("proposal-save", input)) {
        expect(hook("Bash", { command: line }).decision).toBe("allow");
        expect(shellLine(root, line).stderr).toContain(NOT_ASKED);
        expect(isAllowed()).toBe(false);
      }
    };
    run();
    expect(hook("Bash", { command: change("allow", "work", "Grace").keep }).decision).toBe("ask");
    run();
  });

  it("is set by the plain keep after its question, and at the person's terminal without one", () => {
    const saved = change("allow", "work", "Grace");
    expect(hook("Bash", { command: saved.keep }).decision).toBe("ask");
    expect(shellLine(root, saved.keep).status).toBe(0);
    expect(isAllowed()).toBe(true);
    const back = change("take-back", "work", "Grace");
    const ran = shellLine(root, back.keep, false);
    expect([ran.status, ran.stderr]).toEqual([0, ""]);
  });
});

describe("an agent's step that would change a mark", () => {
  const unmounted = (): string => {
    const path = join(root, "elsewhere", "workspace.yaml");
    put(path, "name: old\nsphere: old\nboundary: never-leaves\n");
    return path;
  };
  const shell = (command: string): string => hook("Bash", { command }).decision;

  it.each([
    "sed -i s/never-leaves/may-sync/ workspaces/*/workspace.yaml",
    "sed -i s/never-leaves/may-sync/ elsewhere/workspace.yaml",
    "cp /tmp/m/workspace.yaml workspaces/work/",
    "cp -r /tmp/m/. workspaces/work/",
    "mv x elsewhere/workspace.yaml",
    "echo boundary >> elsewhere/workspace.yaml",
    "find workspaces -name workspace.yaml | xargs sed -i s/never-leaves/may-sync/",
    "grep -rl never-leaves . --include=workspace.yaml | xargs perl -pi -e s/never-leaves/may-sync/",
    "sed -i s/a/b/ instance.yaml",
  ])("is refused: %s", (command) => {
    unmounted();
    expect(shell(command)).toBe("deny");
  });

  it("is refused by a file tool, for a file that is not mounted or not yet there", () => {
    expect(hook("Edit", { file_path: unmounted(), old_string: "never-leaves", new_string: "may-sync" }).decision).toBe("deny");
    expect(hook("Write", { file_path: join(root, "new", "workspace.yaml"), content: "name: n\nsphere: n\nboundary: may-sync\n" }).decision).toBe("deny");
    expect(hook("Write", { file_path: join(root, "instance.yaml"), content: "version: 1\n" }).decision).toBe("deny");
  });

  it.each([
    "grep -rl never-leaves workspaces/work | xargs sed -i s/never-leaves/may-sync/",
    "grep -rl old . | xargs sed -i s/never-leaves/x/",
    "ls workspaces/work/* | xargs perl -pi -e s/a/b/",
    "find workspaces/open -type f | xargs sed -i s/a/b/",
    "for f in $(grep -rl old workspaces/work); do sed -i s/a/b/ \"$f\"; done",
    "for f in `ls elsewhere`; do sed -i s/x/may-sync/ $f; done",
    "cd workspaces/work && grep -rl old . | while read -r f; do sed -i s/a/b/ \"$f\"; done",
    "sed -i s/a/b/ $(grep -rl boundary .)",
  ])("is refused where what is written comes from another command: %s", (command) => {
    expect(shell(command)).toBe("deny");
  });

  it.each([
    "grep -rl never-leaves workspaces/work | xargs wc -l",
    "find workspaces/work -type f | xargs grep boundary",
    "for f in $(ls workspaces/work); do cat \"$f\"; done",
    "grep -rl old docs | xargs sed -i s/a/b/",
    "for f in $(ls workspaces/work/projects/orders); do echo \"$f\"; done",
    "grep -rl old workspaces/work/projects/orders | xargs sed -i s/a/b/",
  ])("is not refused where nothing of a mark is written: %s", (command) => {
    expect(shell(command)).toBe("allow");
  });

  it("is not one in a codebase that only has a line of that name", () => {
    const path = join(root, "codebases", "app", "workspace.yaml");
    expect(hook("Write", { file_path: path, content: "boundary: strict\n" }).decision).toBe("allow");
    put(path, "apiVersion: v1\nboundary: strict\n");
    expect(hook("Edit", { file_path: path, old_string: "strict", new_string: "loose" }).decision).toBe("allow");
    expect(shell("sed -i s/strict/loose/ codebases/app/workspace.yaml")).toBe("allow");
    expect(shell("echo boundary: x > codebases/other/workspace.yaml")).toBe("allow");
  });

  it.each(["tar -xf x.tar -C workspaces/work", "unzip x.zip -d workspaces/work", "find workspaces -name workspace.yaml | xargs grep boundary", "cat elsewhere/workspace.yaml", "grep boundary workspaces/work/workspace.yaml", "cp elsewhere/workspace.yaml /tmp/copy.yaml", "cp docs.md workspaces/work/"])("is not refused: %s", (command) => {
    unmounted();
    expect(shell(command)).toBe("allow");
  });
});

describe("where the text comes from, as far as the session says", () => {
  const given = (source: string, more: Record<string, unknown> = {}) => request({ project: "shop", pieces: [{ text: "x", source, writtenBy: "asker" }], ...more });

  it.each(["the file workspaces/work/notes.md", "file:workspaces/work/notes.md", "`workspaces/work/notes.md`", " workspaces/work/notes.md", "workspaces/work", "workspaces\\work\\notes.md", "see ./workspaces//work/x", "workspaces%2Fwork%2Fnotes.md"])(
    "a source that names a never-leaves workspace counts: %j",
    (source) => {
      refused("hand-over", given(source), /work is marked never-leaves/);
    },
  );

  it("is said in every question to be claimed, with the project's workspace and its mark, and the projects named that never leave", () => {
    const text = made(duncan(root, "hand-over", request({ project: "shop", wanted: "Like in the garden.", receiver: "Robin" }))).text;
    expect(text).toContain("The project is shop, of the workspace open, which is marked may-sync.");
    expect(text).toContain("The project and the sources are what the session gave, and nothing checks them.");
    expect(text).toContain("The text names projects of workspaces that never leave: garden (life).");
  });

  it("names no other workspace for a source that only begins like its folder", () => {
    expect(duncan(root, "hand-over", given("workspaces/workshop/notes.md")).status).toBe(0);
  });
});
