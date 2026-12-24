import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { assessProof } from "../validation/verify-quality";

/** The documents say how the workflow judges work by its proof, and every proof they show passes the check that a plan's proofs meet. */

const repo = join(__dirname, "..", "..", "..");
const read = (path: string): string => readFileSync(join(repo, path), "utf-8");

/** The documents a person or an agent reads, from the checkout's root. */
const DOCUMENTS = ["README.md", "docs", "mcp-server/TOOLS.md", "domains/it/playbooks", "domains/it/agent-rules.md", "domains/it/control-posture.md"];

function filesAt(path: string): string[] {
  if (!statSync(join(repo, path)).isDirectory()) return [path];
  return readdirSync(join(repo, path)).flatMap((name) => filesAt(`${path}/${name}`)).filter((file) => file.endsWith(".md"));
}

/** Each proof a text shows as a plan would hold it: a task's verify or aimSeen, and the command of a Done When entry, in JSON or in a plan's own lines. */
function proofsIn(text: string): string[] {
  const found: string[] = [];
  for (const line of text.split("\n")) {
    for (const match of line.matchAll(/"(verify|aimSeen)":\s*"((?:\\.|[^"\\])*)"/g)) found.push(JSON.parse(`"${match[2]}"`));
    if (/"outcome":/.test(line)) for (const match of line.matchAll(/"command":\s*"((?:\\.|[^"\\])*)"/g)) found.push(JSON.parse(`"${match[1]}"`));
    const planLine = /^\s+(?:verify|aimSeen|- command):\s+(.+)$/.exec(line);
    if (planLine) found.push(planLine[1].trim());
  }
  return found;
}

describe("the proofs the documents show", () => {
  const shown = DOCUMENTS.flatMap(filesAt).flatMap((file) => proofsIn(read(file)).map((proof) => ({ file, proof })));

  it("are found, the beginner's example among them", () => {
    expect(shown.length).toBeGreaterThanOrEqual(3);
    expect(shown.filter(({ file }) => file === "docs/getting-started.md").map(({ proof }) => proof)).toEqual(["npm --prefix codebases/my-app test -- sign-in", "npm --prefix codebases/my-app test -- sign-in"]);
  });

  it("each pass the check that a plan's proofs meet", () => {
    const refused = shown.filter(({ proof }) => !assessProof(proof).runnable).map(({ file, proof }) => `${file}: ${proof}: ${assessProof(proof).reason}`);
    expect(refused).toEqual([]);
  });

  it("would name a proof whose failure is swallowed, as the old example was", () => {
    const old = '          "verify": "curl -i -d email=...&password=... localhost:3000/sign-in | head -1",';
    const [proof] = proofsIn(old);
    expect(proof).toBe("curl -i -d email=...&password=... localhost:3000/sign-in | head -1");
    expect(assessProof(proof).runnable).toBe(false);
    expect(proofsIn('{ "outcome": "it shows", "command": "npm test | tail -5" }\n  - command: echo done\n')).toEqual(["npm test | tail -5", "echo done"]);
  });
});

describe("the guide on working by proof", () => {
  const guide = read("docs/guides/working-by-proof.md");

  it("says what done means, the kinds of work, what a close shows, the round at the end and what is not caught", () => {
    for (const heading of ["## What done means", "## The kinds of work", "## What a close shows", "## The round at the end", "## What is not caught"]) {
      expect(guide).toContain(`\n${heading}\n`);
    }
    for (const part of ["`behaviour: keeps`", "`second reader`", "proven once only", "does this command show this outcome", "what could be broken while it still passes", "`found-later`"]) {
      expect(guide).toContain(part);
    }
    expect(guide).not.toContain("\u2014");
  });

  it("is named by the beginner's guide", () => {
    expect(read("docs/getting-started.md")).toContain("`docs/guides/working-by-proof.md`");
  });
});

describe("the reference", () => {
  const tools = read("mcp-server/TOOLS.md");

  it("names every field, answer and command the proof work brought", () => {
    for (const field of ["`behaviour`", "`aim`", "`aimSeen`", "`kind`", "`kindReason`", "`reader`", "`proofs`", "`weakened`", "`claimed`", '`outcome: "built"`', "`waiting`", "`advisories`"]) {
      expect(tools).toContain(field);
    }
    for (const section of ["## review-plan", "## looks", "## found-later"]) expect(tools).toContain(`\n${section}\n`);
    for (const rule of ["verify-unread", "verify-looks-only", "one-proof-two-tasks", "done-when-unseen"]) expect(tools).toContain(`\`${rule}\``);
    expect(tools).not.toContain("oversized-task");
    expect(tools).not.toContain("the CLI does not execute the commands");
  });

  it("and the feature maps no longer review a plan by its size", () => {
    for (const map of ["docs/feature-map/duncan.html", "docs/feature-map/repo-as-a-graph.html"]) expect(read(map)).not.toMatch(/oversized[- ]task/);
  });
});
