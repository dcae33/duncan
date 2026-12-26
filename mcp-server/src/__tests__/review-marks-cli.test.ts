// The sandbox shows its own /tmp, so the install of this test lies under /var/tmp.
jest.mock("node:os", () => ({ ...jest.requireActual<typeof import("node:os")>("node:os"), tmpdir: () => "/var/tmp" }));

import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { makeInstallFixture, treeRoot, type InstallFixture } from "./helpers/install-fixture";
import { machineCheck } from "./helpers/sandbox-fixture";

/**
 * A work from the request to the close through the built command of an install: one return, the
 * second review, the person's yes to the approval and the close. A program named like the host's CLI
 * stands in for the reviewer and starts no model.
 */

jest.setTimeout(300_000);

let fixture: InstallFixture;
let repository: string;
let binFolder: string;

const STUB = `#!/usr/bin/env node
const fs = require("node:fs");
const request = process.argv[process.argv.indexOf("-p") + 1];
const isMended = fs.readFileSync("a.ts", "utf-8").includes("mended");
const ids = [...request.matchAll(/^- ((?:FR|done)-\\d+):/gm)].map((found) => found[1]);
const evidence = [{ file: "a.ts", line: 1, text: "one" }];
const names = ["signInAccess", "keysSecrets", "personalData", "changedDefault", "dataLoss", "irreversible"];
const answer = {
  findings: isMended ? [] : [{ kind: "defect", certainty: "shown", file: "a.ts", line: 2, wrong: "it fails on two", case: "a list of two", part: 2, weight: "must-close" }],
  parts: [1, 2, 3, 4, 5].map((part) => ({ part, mark: part === 2 && !isMended ? "must-close" : "good", evidence })),
  requirements: ids.map((id) => ({ id, met: true, evidence })),
  earlier: isMended ? [{ id: "f1", state: "gone", evidence }] : [],
  risk: { level: "low", reason: "one line changed", asked: Object.fromEntries(names.map((name) => [name, { yes: false, saw: "nothing of it" }])) },
  title: "The list holds two",
  changed: "A list of two is read.",
  couldGoWrong: "Nothing seen.",
  unsure: "Nothing.",
  tries: ["Read a list of two"],
};
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "stub-1", apiKeySource: "none" }));
console.log(JSON.stringify({ type: "result", result: JSON.stringify(answer), session_id: "stub-1", usage: { input_tokens: 100, output_tokens: 10 } }));
`;

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: repository, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
}

function put(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function duncan(command: string, input: unknown): any {
  const result = spawnSync("node", [join(fixture.engineDir, "mcp-server", "dist", "cli.js"), command, JSON.stringify(input)], {
    encoding: "utf-8",
    cwd: join(fixture.base, "home"),
    env: { ...fixture.environment(), PATH: `${binFolder}:${process.env.PATH}` },
    timeout: 120_000,
  });
  return result.status === 0 ? JSON.parse(result.stdout) : { refused: result.stderr };
}

const reviewed = (input: Record<string, unknown>): any => {
  const planned = duncan("review-change", input);
  return duncan("review-change", { ...input, confirm: planned.confirm });
};

beforeEach(async () => {
  fixture = await makeInstallFixture("review-marks-cli-");
  await fixture.addBuiltCommand();
  cpSync(join(treeRoot, "domains", "it", "review"), join(fixture.engineDir, "domains", "it", "review"), { recursive: true });
  repository = join(fixture.root, "codebases", "demo");
  mkdirSync(repository, { recursive: true });
  git("init", "-q", "-b", "main");
  put(join(repository, "a.ts"), "one\ntwo\n");
  git("add", "-A");
  git("commit", "-q", "-m", "first");
  git("tag", "v1");
  git("switch", "-q", "-c", "work");
  put(join(repository, "a.ts"), "one\n2\n");
  const project = join(fixture.root, "workspaces", "main", "projects", "demo");
  put(join(project, "project.md"), "# demo\n");
  put(join(project, "specs", "feature.md"), "# feature\n");
  put(join(project, "plans", "20261201-feat.md"), "# feat\n\n## Done When\n- the file is there\n  - command: test -f codebases/demo/a.ts\n\n## Spec\nspecs/feature.md\n\n## Phase 1\n\n- task: P1.1\n  name: the work\n  files: [codebases/demo/a.ts]\n");
  put(join(project, "state", "meta.yaml"), "version: 2\nlastUpdated: ''\nactiveMilestones: [feat]\n");
  put(join(project, "state", "milestones", "feat.yaml"), "milestone: feat\nplan: 20261201-feat.md\ntasks:\n  P1.1:\n    status: done\n");
  binFolder = join(fixture.base, "host-stub");
  put(join(binFolder, "claude"), STUB);
  chmodSync(join(binFolder, "claude"), 0o755);
});
afterEach(async () => {
  await fixture.cleanup();
});

const itWithSandbox = machineCheck.available ? it : it.skip;
const request = { project: "demo", plan: "20261201-feat.md", marks: true, model: "sonnet" };

itWithSandbox("goes from the request over one return to the approval and the close", () => {
  const first = reviewed({ ...request, from: "v1" });
  expect(first).toMatchObject({ next: "back" });
  expect(duncan("complete", { project: "demo", milestone: "feat" }).refused).toContain("went back to its builder");

  put(join(repository, "a.ts"), "one\n2 mended\n");
  const second = reviewed(request);
  expect(second.next).toBe("person");
  const page = second.findings.join("\n");
  expect(page).toContain("How often the answer differed");
  const given = JSON.parse(/review-answer '(\{.*?\})'/.exec(page)![1]);

  const saved = duncan("review-answer", given);
  expect(saved.text).toContain("The list holds two");
  expect(duncan("complete", { project: "demo", milestone: "feat" }).refused).toContain("has no answer of yours");

  const kept = duncan("keep", JSON.parse(/'(.*)'$/.exec(saved.keep)![1]));
  expect(kept.result).toMatchObject({ answer: "approve", message: "The list holds two" });
  expect(kept.result.lines.at(-1)).toContain("push -u origin work");
  expect(duncan("complete", { project: "demo", milestone: "feat" })).toMatchObject({ outcome: "completed" });
  expect(git("log", "--format=%s")).toBe("first");
  expect(duncan("looks", { startLines: false }).pages).toBeUndefined();
  expect(JSON.parse(readFileSync(second.record.replace(/\.json$/, ".answer"), "utf-8"))).toMatchObject({ answer: "approve" });
});
