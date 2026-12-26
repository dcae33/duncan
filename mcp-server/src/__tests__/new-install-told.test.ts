import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { makeInstallFixture, treeRoot, version, type InstallFixture } from "./helpers/install-fixture";

/** What an agent is told in an install as install-init makes it: the start page, and find before anything is written. */

let fixture: InstallFixture;
let engine = "";

const call = (command: string, input: unknown): any => {
  const result = spawnSync("node", [join(engine, "mcp-server", "dist", "cli.js"), command, JSON.stringify(input)], { cwd: fixture.root, encoding: "utf-8", env: fixture.environment(), timeout: 90_000 });
  expect({ command, status: result.status, stderr: result.stderr }).toEqual({ command, status: 0, stderr: "" });
  return JSON.parse(result.stdout);
};
const ask = (question: string): { passages: { file: string }[]; message?: string; lookIn?: string[] } => call("find", { question });

beforeAll(async () => {
  fixture = await makeInstallFixture("new-install-told-");
  await fixture.addBuiltCommand();
  // The fixture's own install is unmade: install-init refuses a folder that holds one.
  await rm(join(fixture.root, "instance.yaml"));
  await rm(join(fixture.root, "workspaces"), { recursive: true });
  engine = fixture.engineDir;
  await cp(join(treeRoot, "docs", "guides"), join(engine, "docs", "guides"), { recursive: true });
  await writeFile(join(engine, "CLAUDE.md"), "# Engine\n", "utf-8");
  await cp(join(treeRoot, "engine-manifest.yaml"), join(engine, "engine-manifest.yaml"));
  call("install-init", { name: "main", boundary: "never-leaves" });
}, 120_000);
afterAll(() => fixture.cleanup());

const OTHER_WORK = [
  "how do we run the tests of the web shop?",
  "who reviews a change before it goes to production?",
  "when does the session of the choir start?",
  "what is the plan for the new kitchen?",
  "may the trainee change the prices without asking?",
  "what has to be done before the shop opens?",
  "who is allowed to open the safe?",
  "which model of oven do we have?",
  "what must a new colleague read first?",
  "when is the next meeting with the supplier?",
  "can a buyer change the delivery address after paying?",
  "where is the password of the staging server kept?",
];

const OF_DUNCAN = [
  "what does a workspace boundary do?",
  "how do I close a milestone?",
  "what does claim-task do?",
  "how do I run a heavy job with heavy-run?",
  "which skill reviews a plan before the work?",
  "how do sub-agents work?",
  "what is a control posture?",
  "what does a checkpoint keep?",
  "how do I upgrade Duncan?",
  "where do personas live in a workspace?",
  "what do the hooks refuse?",
];

describe("a new install", () => {
  it("sends to no file of a workspace that may not be there", () => {
    const told = readFileSync(join(fixture.root, "AGENTS.md"), "utf-8")
      .split("\n")
      .filter((line) => /\bread\b/i.test(line))
      .flatMap((line) => [...line.matchAll(/workspace's `([^`]+\.md)`( where there is one)?/g)].map(([, file, mayLack]) => ({ file, mayLack: mayLack !== undefined })));
    expect(told.length).toBeGreaterThan(0);
    expect(told.filter(({ file, mayLack }) => !mayLack && !existsSync(join(fixture.root, "workspaces", "main", file)))).toEqual([]);
  });

  it("says the same in the agents' rules", () => {
    const line = readFileSync(join(engine, "domains", "it", "agent-rules.md"), "utf-8").split("\n").find((one) => one.startsWith("- **Conventions**"));
    expect(line).toContain("`conventions.md` where there is one");
  });

  it.each(OTHER_WORK)("answers '%s' with no text of Duncan, and says there are no records yet", (question) => {
    const answer = ask(question);
    expect(answer.passages.map((passage) => passage.file)).toEqual([]);
    expect(answer.message).toContain("no records yet");
    expect(answer.lookIn).toBeUndefined();
    expect(answer.message).not.toContain("nothing has been written");
  });

  it("is answered about Duncan itself", () => {
    expect(OF_DUNCAN.filter((question) => ask(question).passages.length === 0).length).toBeLessThanOrEqual(2);
  }, 60_000);

  it("says that texts of Duncan were held back, and how to ask for them", () => {
    expect(ask("who is allowed to open the safe?").message).toContain("if you ask about Duncan, name it in the question");
  });

  it.each([
    "where is what I tell Duncan to remember kept?",
    "what does Duncan do at night?",
    "how do I undo an upgrade?",
    "what does the digest tell me?",
  ])("holds nothing back from '%s', which names Duncan or a skill of it", (question) => {
    expect(ask(question).passages.length).toBeGreaterThan(0);
  });

  it("finds what a person wrote in a README, and in the shipped one beside its own lines", async () => {
    const areas = join(fixture.root, "workspaces", "main", "areas");
    await mkdir(join(areas, "garden"), { recursive: true });
    await writeFile(join(areas, "garden", "README.md"), "# Garden\n\nThe roses are cut in February.\n");
    const shipped = readFileSync(join(areas, "README.md"), "utf-8");
    await writeFile(join(areas, "README.md"), `${shipped}\n## Bakery\n\nThe oven is cleaned on Mondays by Vera.\n`);
    expect(ask("when do we cut the roses?").passages.map((passage) => passage.file)).toEqual(["workspaces/main/areas/garden/README.md"]);
    expect(ask("who cleans the oven on Mondays?").passages.map((passage) => passage.file)).toEqual(["workspaces/main/areas/README.md"]);
    expect(ask("what is an area that has no end date?").passages.map((passage) => passage.file)).not.toContain("workspaces/main/areas/README.md");
    await rm(join(areas, "garden"), { recursive: true });
    await writeFile(join(areas, "README.md"), shipped);
  });

  it("does not say that there are no records where a person wrote a skill of their own", async () => {
    const skill = join(fixture.root, "workspaces", "main", "skills", "bake-bread");
    await mkdir(skill, { recursive: true });
    await writeFile(join(skill, "SKILL.md"), "---\nname: bake-bread\ndescription: Use to bake bread of rye\n---\n\n# Bake bread\n");
    expect(ask("when is the next meeting with the supplier?").message).not.toContain("no records yet");
    await rm(join(fixture.root, "workspaces", "main", "skills"), { recursive: true });
  });

  it("counts a project of headings alone as no record, and a written line as one", async () => {
    const project = join(fixture.root, "workspaces", "main", "projects", "shop");
    await mkdir(project, { recursive: true });
    for (const name of ["project", "roadmap", "summary", "todos"]) await writeFile(join(project, `${name}.md`), `# shop ${name}\n\n`);
    expect(ask(OTHER_WORK[0]).message).toContain("no records yet");
    await writeFile(join(project, "todos.md"), "# shop Todos\n\n- [ ] Order flour.\n");
    const answer = ask(OTHER_WORK[0]);
    expect(answer.message).toContain("Nothing in the records bears");
    expect(answer.lookIn).toContain("workspaces/main/projects/shop/todos.md");
  });
});
