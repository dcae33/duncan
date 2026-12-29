import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { commitFiles, git } from "./helpers/knowledge-fixture";
import { makeInstallFixture, treeRoot, version, type InstallFixture } from "./helpers/install-fixture";

/**
 * The guide for two or three developers: every part of the first day is in it, and every line of it
 * runs as it stands, for two people, on scratch installs and a scratch repository.
 */

jest.setTimeout(600_000);

const GUIDE = join(treeRoot, "docs", "guides", "shared-pages.md");
const read = (file: string): string => (existsSync(file) ? readFileSync(file, "utf-8") : "");
const guide = read(GUIDE);
const blocks = [...guide.matchAll(/^```(\w*)\n([\s\S]*?)^```$/gm)].map(([, language, text]) => ({ language, text }));
const used = new Set<number>();

/** The one block of the guide that is this, or holds all of these. */
function block(...holding: string[]): string {
  return only(holding.join(" + "), (text) => holding.every((part) => text.includes(part)));
}

/** A block of git lines on the code's repository, named by all of it, so that a line added to it is noticed. */
function gitBlock(...lines: string[]): string {
  const whole = `${lines.map((line) => `git -C codebases/bakery/shop-api ${line}`).join("\n")}\n`;
  return only(whole, (text) => text === whole);
}

function only(named: string, isMeant: (text: string) => boolean): string {
  const found = blocks.flatMap(({ text }, at) => (isMeant(text) ? [at] : []));
  // The guide may give one line twice; two that differ would leave one of them unrun.
  expect({ named, texts: new Set(found.map((at) => blocks[at].text)).size }).toEqual({ named, texts: 1 });
  for (const at of found) used.add(at);
  return blocks[found[0]].text;
}

const MARK = "quietly-private-7319";

interface Person {
  install: InstallFixture;
  clone: string;
  /** A block of the guide, run as it stands in this person's install, with the places it leaves open filled in. */
  run: (script: string, filled?: Record<string, string>, expected?: number) => string;
  /** A line that asks, and the guide's line that says yes to its answer. */
  yes: (script: string) => Record<string, any>;
}

const identity = { GIT_AUTHOR_NAME: "Sam", GIT_AUTHOR_EMAIL: "sam@example.org", GIT_COMMITTER_NAME: "Sam", GIT_COMMITTER_EMAIL: "sam@example.org" };
const people: InstallFixture[] = [];

async function person(filledFor: Record<string, string>): Promise<Person> {
  const install = await makeInstallFixture("duncan-guide-");
  people.push(install);
  await install.addBuiltCommand();
  const launcher = join(install.root, "duncan");
  writeFileSync(launcher, `#!/bin/sh\nexec node "$(dirname "$0")/engine/${version}/mcp-server/dist/cli.js" "$@"\n`);
  chmodSync(launcher, 0o755);
  const env: NodeJS.ProcessEnv = { ...install.environment(), ...identity };
  delete env.CLAUDECODE;
  const run: Person["run"] = (script, filled = {}, expected = 0) => {
    const line = Object.entries({ ...filledFor, ...filled }).reduce((text, [open, value]) => text.split(open).join(value), script);
    const done = spawnSync("bash", ["-euo", "pipefail", "-c", line], { cwd: install.root, env, encoding: "utf-8", timeout: 120_000 });
    expect({ line, status: done.status, stderr: done.status === expected ? "" : done.stderr }).toEqual({ line, status: expected, stderr: "" });
    return done.stdout;
  };
  const yes: Person["yes"] = (script) => {
    const asked = JSON.parse(run(script)) as Record<string, any>;
    run(block("./duncan keep "), { "<name>": asked.name, "<mark>": asked.mark });
    return asked;
  };
  return { install, clone: join(install.root, "codebases", "bakery", "shop-api"), run, yes };
}

/** What the platform does when a pull request is merged; no line of the guide, since it is a button there. */
function merge(address: string, branch: string): void {
  const at = mkdtempSync(join(dirname(address), "merge-"));
  execFileSync("git", ["clone", "-q", address, at]);
  execFileSync("git", ["merge", "-q", "--no-ff", "-m", `Merge ${branch}`, `origin/${branch}`], { cwd: at, env: { ...process.env, ...identity } });
  execFileSync("git", ["push", "-q", "origin", "main"], { cwd: at });
}

const edit = (file: string, from: string, to: string): void => {
  const text = readFileSync(file, "utf-8");
  expect(text).toContain(from);
  writeFileSync(file, text.replace(from, to));
};

afterAll(async () => {
  for (const install of people) await install.cleanup();
});

describe("the guide on shared pages", () => {
  it("has every part of the first day and says its limits plainly", () => {
    const text = guide.replace(/\s+/g, " ");
    const parts: [string, string[]][] = [
      ["first day", ["never-leaves", "installing.md", ".ai/deny-list.yaml", "codebases/bakery/shop-api"]],
      ["pulling", ["before your first question of the day"]],
      ["code and page", ["one pull request", "When two changes met", "Do not merge a page by hand"]],
      ["private", ["stays in the history", "not backed up by the repository"]],
      ["scan", ["before each push", "changed by hand pass no question"]],
      ["one folder name", ["the same folder name"]],
      ["page last", ["once the code stands", "proposed again"]],
      ["checked", ["fingerprint", "What it cannot see"]],
      ["colleagues", ["the day it was copied", "Azure DevOps", "Stakeholder", "Basic"]],
      ["keeper", ["## The keeper", "approves nothing"]],
      ["wrong answer", ["## A wrong answer"]],
      ["leaving", ["## How to leave", "first go to the main branch and pull", "asItIs"]],
      ["who types", ["does not run `commit`, `push` or `merge`", "you type those lines yourself"]],
      ["too long for one question", ["9,000 characters", "carry in rounds"]],
      ["second developer", ["The first of you has the line already"]],
      ["limits", ["means harm", "a private note", "owner's eye alone", "without a word", "sparse checkout", "long line", "at carrying only"]],
    ];
    for (const [part, said] of parts) for (const words of said) expect({ part, words, held: text.includes(words) }).toEqual({ part, words, held: true });
  });

  it("says before the copy's lines are pushed that a stopped block is to stop the next", () => {
    const at = guide.indexOf("If either block stopped, leave this one out.");
    expect(at).toBeGreaterThan(guide.indexOf("## The copy for colleagues"));
    expect(guide.slice(at).split("\n").slice(1).find((line) => line !== "")).toBe("```bash");
  });

  it("is linked from the two guides it grows out of", () => {
    for (const from of ["knowledge-base.md", "review.md"]) expect(read(join(treeRoot, "docs", "guides", from))).toContain("](shared-pages.md)");
  });

  it("runs, line by line, for two people", async () => {
    expect(blocks.length).toBeGreaterThan(0);
    const places: Record<string, string> = {};
    const first = await person(places);
    const second = await person(places);
    const base = first.install.base;
    const code = join(base, "shop-api.git");
    const copy = join(base, "bakery-pages.git");
    places["<code-address>"] = code;
    places["<copy-address>"] = copy;
    for (const bare of [code, copy]) execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
    const seed = join(base, "seed");
    execFileSync("git", ["clone", "-q", code, seed], { stdio: "ignore" });
    mkdirSync(join(seed, "src"));
    writeFileSync(join(seed, "src", "slots.ts"), "export const SLOT_MINUTES = 10;\n");
    git(seed, ["add", "-A"]);
    execFileSync("git", ["commit", "-q", "-m", "First"], { cwd: seed, env: { ...process.env, ...identity } });
    git(seed, ["push", "-q", "origin", "HEAD:main"]);

    // Each person's install: a workspace that never leaves, the list of words, the project, the clone.
    for (const one of [first, second]) {
      expect(one.run(block("./duncan workspaces"))).toContain("never-leaves");
      mkdirSync(join(one.install.root, ".ai"), { recursive: true });
      writeFileSync(join(one.install.root, ".ai", "deny-list.yaml"), block("version: 1", "patterns:"));
      one.run(block("./duncan init "));
      one.run(block("git clone <code-address>"));
      writeFileSync(join(one.install.root, "workspaces", "main", "memory", "own.md"), `${MARK}\n`);
    }

    // What the first developer knew before there was anything shared.
    const ownFolder = join(first.install.root, "workspaces", "main", "projects", "bakery-shop");
    mkdirSync(join(ownFolder, "decisions"), { recursive: true });
    writeFileSync(join(ownFolder, "decisions", "2026-03-04-counter.md"), "# Money at the counter\n\n**Date**: 2026-03-04\n\nNobody pays on the web.\n");
    appendFileSync(join(ownFolder, "todos.md"), `\n- ${MARK}\n`);
    first.yes(`./duncan knowledge-propose '${JSON.stringify({ project: "bakery-shop", pages: [{ topic: "pickup-slots", answer: "Ten minutes each.", facts: [{ says: "A pickup slot lasts ten minutes.", source: "bakery/shop-api:src/slots.ts SLOT_MINUTES" }] }, { topic: "payment", title: "How people pay", answer: "Only at the counter.", facts: [{ says: "Orders are paid at the counter.", source: "decisions/2026-03-04-counter.md" }] }] })}'`);

    first.run(gitBlock("switch -c shared-pages"));
    const carried = first.yes(block("knowledge-place", '"topics":"all"'));
    expect(carried.text).toContain("Everybody who can read the repository reads these pages");
    first.run(gitBlock("add docs/project"));
    first.run(block("./duncan scan-personal"));
    expect(JSON.parse(first.run(block("./duncan validate"))).violations).toEqual([]);
    first.run(gitBlock('commit -m "Start the shared pages"'));
    first.run(gitBlock("push -u origin shared-pages"));
    merge(code, "shared-pages");

    // Pulling, the second developer's one line, and three questions.
    for (const one of [first, second]) one.run(gitBlock("switch main", "pull --ff-only"));
    const line = block("knowledge-place", '"repository":"bakery/shop-api"}');
    second.yes(line);
    const answers = second.run(block("./duncan find")).trim().split("\n");
    expect(answers.map((answer) => answer.includes('"shared":true'))).toEqual([true, true, true]);

    // A change of the code and of its page in one pull request.
    second.run(gitBlock("switch -c longer-slots"));
    edit(join(second.clone, "src", "slots.ts"), "10", "15");
    second.yes(block('"says":"A pickup slot lasts fifteen minutes."'));
    second.run(gitBlock("add src docs/project"));
    second.run(block("./duncan scan-personal"));
    expect(JSON.parse(second.run(block("./duncan validate"))).violations).toEqual([]);
    expect(second.run(block("knowledge-drift", '"copy"'))).toContain('"fresh": 1');
    second.run(gitBlock('commit -m "Pickup slots of fifteen minutes"'));
    second.run(gitBlock("push -u origin longer-slots"));

    // Meanwhile the first changes the same code and page, and comes second.
    first.run(gitBlock("switch -c longer-slots"));
    merge(code, "longer-slots");
    edit(join(first.clone, "src", "slots.ts"), "10", "20");
    first.yes(block('"says":"A pickup slot lasts fifteen minutes."'));
    first.run(gitBlock("add src docs/project"));
    first.run(gitBlock('commit -m "Pickup slots of fifteen minutes"'));
    first.run(gitBlock("fetch origin", "merge origin/main"), {}, 1);
    // The code is the developers' own to settle.
    writeFileSync(join(first.clone, "src", "slots.ts"), "export const SLOT_MINUTES = 20;\n");
    first.run(gitBlock("checkout origin/main -- docs/project/knowledge/pickup-slots.md", "add src", "commit --no-edit"));
    const again = first.yes(block('"says":"A pickup slot lasts twenty minutes."'));
    expect(again.text).toContain("fifteen minutes");
    first.run(gitBlock("add docs/project", 'commit -m "Pickup slots of twenty minutes"', "push -u origin longer-slots"));
    merge(code, "longer-slots");

    // The second pulls and gets the first's answer; put together by git or not, a page is proposed again.
    second.run(gitBlock("switch main", "pull --ff-only", "switch -c mended-slot"));
    expect(second.run(block("./duncan find"))).toContain("twenty minutes");
    second.yes(block("knowledge-propose", '{"topic":"pickup-slots"}'));

    // A wrong answer, mended the same day.
    second.yes(block("knowledge-propose", "from the start of the slot"));
    second.run(block("./duncan knowledge-search"));
    second.run(gitBlock("add src docs/project", 'commit -m "Mend the page on pickup slots"', "push -u origin mended-slot"));
    merge(code, "mended-slot");

    // Code that moves without its page: the answer and the list both say so.
    second.run(gitBlock("switch main", "pull --ff-only"));
    git(second.clone, ["switch", "-q", "-c", "code-alone"]);
    edit(join(second.clone, "src", "slots.ts"), "20", "25");
    git(second.clone, ["add", "src"]);
    execFileSync("git", ["commit", "-q", "-m", "Slots of 25"], { cwd: second.clone, env: { ...process.env, ...identity } });
    git(second.clone, ["push", "-q", "origin", "code-alone"]);
    merge(code, "code-alone");
    first.run(gitBlock("switch main", "pull --ff-only"));
    expect(first.run(block("./duncan find"))).toContain('"moved"');
    expect(first.run(block("knowledge-drift", '{"project":"bakery-shop"}'))).toContain('"stale": 1');

    // The copy for colleagues: docs/project/ of the merged main branch, and the first page with its day.
    first.run(block("git clone <copy-address>"));
    const copyBlocks = [block("archive origin/main:docs/project"), block("cat > ../bakery-pages/README.md"), block("push origin HEAD:main")];
    writeFileSync(join(first.clone, "src", "not-merged.ts"), MARK);
    for (const lines of copyBlocks) first.run(lines);

    const listed = (bare: string, tree: string): string[] => execFileSync("git", ["ls-tree", "-r", "--name-only", tree], { cwd: bare, encoding: "utf-8" }).split("\n").filter(Boolean).sort();
    expect(listed(copy, "main")).toEqual([...new Set([...listed(code, "main:docs/project"), "README.md"])].sort());
    const front = execFileSync("git", ["show", "main:README.md"], { cwd: copy, encoding: "utf-8" });
    expect(front).toContain(`Copied on ${execFileSync("date", ["+%F"], { encoding: "utf-8" }).trim()}`);
    expect(front).toContain("](knowledge/INDEX.md)");

    // Pasted into a terminal, where a failed line does not stop the next: nothing is emptied, and no emptied copy goes out.
    const pasted = (script: string): void => void spawnSync("bash", ["-c", script.replaceAll("<copy-address>", copy)], { cwd: first.install.root, env: { ...first.install.environment(), ...identity }, encoding: "utf-8", timeout: 120_000 });
    const pages = join(first.install.root, "..", "bakery-pages");
    const published = (): string[] => listed(copy, "main");
    const index = (): string => read(join(pages, "knowledge", "INDEX.md"));
    const [standing, held] = [published(), index()];
    // The archive cannot be made: the merged branch holds nothing under the name asked.
    pasted(copyBlocks.join("").replaceAll("origin/main:docs/project", "origin/nothing:docs/project"));
    expect({ published: published(), index: index() }).toEqual({ published: standing, index: held });
    // The folder is not the clone of the copy: somebody else's stands where it should.
    renameSync(pages, `${pages}-kept`);
    mkdirSync(pages);
    git(pages, ["init", "-q"]);
    await commitFiles(pages, { "README.md": "mine\n" }, "Mine");
    pasted(copyBlocks.slice(0, 2).join(""));
    expect(read(join(pages, "README.md"))).toBe("mine\n");
    rmSync(pages, { recursive: true });
    // A folder inside a clone of the copy is not its top, so it is not emptied either.
    symlinkSync(join(`${pages}-kept`, "knowledge"), pages);
    pasted(copyBlocks[0]);
    expect(read(join(`${pages}-kept`, "knowledge", "INDEX.md"))).toBe(held);
    rmSync(pages);
    renameSync(`${pages}-kept`, pages);

    // Leaving.
    second.run(gitBlock("switch main", "pull --ff-only"));
    const before = execFileSync("git", ["rev-parse", "main"], { cwd: code, encoding: "utf-8" });
    second.yes(block("knowledge-place", '"to":"workspace"'));
    expect(read(join(second.install.root, "workspaces", "main", "projects", "bakery-shop", "knowledge", "pickup-slots.md"))).toContain("twenty minutes");
    expect(execFileSync("git", ["rev-parse", "main"], { cwd: code, encoding: "utf-8" })).toBe(before);

    // Nothing private got into either history.
    for (const bare of [code, copy]) expect(execFileSync("git", ["log", "-p", "--all"], { cwd: bare, encoding: "utf-8" })).not.toContain(MARK);

    // Every line of the guide was run.
    expect(blocks.filter((_, at) => !used.has(at))).toEqual([]);
  });
});
