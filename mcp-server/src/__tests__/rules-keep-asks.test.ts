import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide, type Decision } from "../rules/decide";
import { loadRules } from "../rules/load";
import { closeProposal, contentOf, PROPOSALS_FOLDER, readProposal, saveProposal } from "../rules/proposals";
import { RULES_SETTINGS_FILE } from "../rules/settings";
import { treeRoot } from "./helpers/install-fixture";

let root: string;
let home: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rules-keep-asks-"));
  home = mkdtempSync(join(tmpdir(), "rules-keep-asks-home-"));
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
  mkdirSync(join(root, "workspaces", "home", "memory"), { recursive: true });
  mkdirSync(join(root, "codebases", "orders"), { recursive: true });
  execFileSync("git", ["init", "--quiet"], { cwd: join(root, "codebases", "orders") });
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

const decideOn = (command: string, tool = "Bash"): Decision =>
  decide({ tool, input: { command }, cwd: root, session: "session-1" }, loadRules({ rootDir: root, engineDir: treeRoot }).rules, { rootDir: root, home }).decision;
const reasonOf = (decision: Decision): string => (decision.decision === "deny" ? decision.reason : `not refused: ${decision.decision}`);

const KINDS: [string, unknown][] = [
  ["established", { target: "workspaces/home/memory/orders.md", date: "2026-12-16" }],
  ["rules-settings", { action: "off", rule: "git-is-the-persons" }],
  ["repository-hook", { repository: "codebases/orders", action: "put" }],
  ["plan-looks", { project: "orders", milestone: "totals", builtAt: "2026-12-16", looks: [{ outcome: "The total is shown", open: "the page of orders", see: "one total" }] }],
  ["review-answer", { project: "orders", review: "2026-12-16T10-00-00Z-01", work: "20261201-totals", look: "A quick look is enough.", answer: "approve", title: "Totals are shown", text: "A total is shown under each order." }],
  ["knowledge", { project: "orders", place: "workspaces/home/projects/orders/knowledge", date: "2026-12-16", files: [{ file: "totals.md", text: "# Totals\n" }] }],
  [
    "hand-over",
    {
      form: "result", id: "abc123", project: "orders", receiver: "Grace", folder: "/srv/duncan/from-grace", masked: false, file: "results/abc123.json", text: "{}",
      counts: { PERSON: 0, EMAIL: 0, PHONE: 0, ACCOUNT: 0, LINK: 0 }, left: [], kept: [], inside: [], stayed: [], namedProjects: [], capitalised: [], standing: [], workspaces: ["home"], neverLeaves: [], noLists: true,
    },
  ],
  ["hand-over-allowance", { action: "allow", workspace: "home", receiver: "Grace", folders: ["/srv/duncan/to-grace"] }],
];
const saved = (kind: string, input: unknown): { name: string; mark: string } => saveProposal(root, contentOf(kind, input));
const inputOf = (proposal: { name: string; mark: string }): string => JSON.stringify({ ...proposal, approved: true });

const HIDDEN: [string, (input: string) => string][] = [
  ["the program in a variable", (input) => `D=./duncan; $D keep '${input}'`],
  ["the command's name in a variable", (input) => `K=keep; ./duncan $K '${input}'`],
  ["inside the program script", (input) => `script -qec "./duncan keep '${input.replace(/"/g, '\\"')}'" /dev/null`],
  ["an inline script", (input) => `node -e 'require("child_process").execFileSync("./duncan", ["keep", process.argv[1]])' '${input}'`],
  ["the mark cut by quotes", (input) => `D=./duncan; $D keep '${input.replace(/("mark":"\w{9})/, "$1''")}'`],
];

describe.each(KINDS)("a saved proposal of the kind %s", (kind, input) => {
  it.each(HIDDEN)("is not kept by a line with %s", (_how, written) => {
    expect(reasonOf(decideOn(written(inputOf(saved(kind, input)))))).toContain("./duncan keep");
  });

  it("is still asked about by the plain keep, bare and through the built command", () => {
    const plain = `./duncan keep '${inputOf(saved(kind, input))}'`;
    expect(decideOn(plain)).toMatchObject({ decision: "ask" });
    expect(decideOn(plain.replace("./duncan", "node engine/1.0.25/mcp-server/dist/cli.js"))).toMatchObject({ decision: "ask" });
  });
});

it("a hidden keep beside a plain one of another proposal is refused", () => {
  const [first, second] = [saved(...KINDS[1]), saved(...KINDS[3])];
  expect(reasonOf(decideOn(`D=./duncan; $D keep '${inputOf(first)}'; ./duncan keep '${inputOf(second)}'`))).toContain("its own");
});

it("holds with every rule switched off for what is not of the memory, and not for the memory, which is then not asked about", () => {
  writeFileSync(join(root, RULES_SETTINGS_FILE), "off: [memory-needs-a-yes, git-is-the-persons]\n");
  const hidden = HIDDEN[0][1];
  for (const [kind, input] of KINDS.slice(1)) expect(decideOn(hidden(inputOf(saved(kind, input))))).toMatchObject({ decision: "deny" });
  expect(decideOn(hidden(inputOf(saved(...KINDS[0]))))).toEqual({ decision: "allow" });
});

it("lines that read or list the proposals pass, and so does a mark that is no open proposal's", () => {
  const proposal = saved(...KINDS[1]);
  const [file] = readdirSync(join(root, PROPOSALS_FOLDER));
  for (const line of [`ls ${PROPOSALS_FOLDER}`, `cat ${PROPOSALS_FOLDER}/${file}`, `grep -l rules-settings ${PROPOSALS_FOLDER}/*`, `echo ${"0123456789abcdef".repeat(2)}`, `git show ${"0123456789abcdef".repeat(2)}01234567`]) {
    expect([line, decideOn(line)]).toEqual([line, { decision: "allow" }]);
  }
  closeProposal(root, readProposal(root, proposal.name));
  expect(decideOn(`echo ${proposal.mark}`)).toEqual({ decision: "allow" });
});

it("a saved file that cannot be read stops no other from being guarded", () => {
  const proposal = saved(...KINDS[1]);
  writeFileSync(join(root, PROPOSALS_FOLDER, "broken.json"), "{");
  expect(decideOn(HIDDEN[0][1](inputOf(proposal)))).toMatchObject({ decision: "deny" });
});

it("holds in PowerShell", () => {
  expect(decideOn(`$d = './duncan'; & $d keep '${inputOf(saved(...KINDS[1]))}'`, "PowerShell")).toMatchObject({ decision: "deny" });
});
