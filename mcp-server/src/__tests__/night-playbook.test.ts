import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

const repoRoot = join(__dirname, "..", "..", "..");
const read = (path: string): string => readFileSync(join(repoRoot, path), "utf-8");
const playbook = read("domains/it/playbooks/night/SKILL.md");
const frontmatter = parseYaml(playbook.slice(4, playbook.indexOf("\n---", 4))) as Record<string, unknown>;

describe("the night playbook", () => {
  it("carries the playbook frontmatter", () => {
    expect(frontmatter.name).toBe("night");
    for (const field of ["description", "argument-hint", "classification-reason"]) expect(typeof frontmatter[field]).toBe("string");
    expect(frontmatter.classification).toBe("judgement");
  });

  it("states the operator's rules", () => {
    const rules = playbook.slice(playbook.indexOf("## The operator's rules"), playbook.indexOf("## Never automatic"));
    expect(rules).toContain("Model work runs only between 1am and 8am, inside the budget");
    expect(rules).toContain("At least 30% of the five-hour usage is free at 8am");
    expect(rules).toContain("at most 50% of the weekly limit, unless the operator has set a higher ceiling");
    expect(rules).toContain("Never extra cost");
    expect(rules).toContain("overage");
    expect(rules).toContain("No codebase changes");
    expect(rules).toContain("Nothing is deleted outside the night's own files");
  });

  it("starts no night and no round itself", () => {
    expect(playbook).toContain("## Never automatic");
    expect(playbook).toContain("You do not start a night.");
    expect(playbook).toContain("a plan reaches the night only after the operator confirmed it in the benchmark skill");
  });

  it("covers queue, skip, override, the dry run and the report, with their commands", () => {
    for (const command of ["night-queue", "night-skip", "night-weekly-override", "night-report", "night-status", "night-stop", "night-shift-install"]) {
      expect(playbook).toContain(command);
    }
    expect(playbook).toContain("\"action\":\"add\",\"kind\":\"benchmark\"");
    expect(playbook).toContain("\"undo\":true");
    expect(playbook).toContain("\"ceiling\":0.7");
  });

  it("runs the runner only as a dry run", () => {
    const calls = [...playbook.matchAll(/cli\.js night-shift-run '(.*)'/g)].map((match) => match[1]);
    expect(calls).toEqual(['{"dryRun":true}']);
    expect(playbook).toContain("Always with `\"dryRun\":true`. Never run it without.");
  });

  it("reports in the report's own order, the change outside the night's files first", () => {
    expect(playbook).toContain("A change outside the night's files is the first thing to say");
    expect(playbook).toContain("Costs are notional");
  });

  it("never names the benchmark runner, while naming night-queue", () => {
    expect(playbook).not.toContain("benchmark-run");
    expect(playbook).toContain("night-queue");
  });

  it("has its three wrappers and a skills-map line", () => {
    for (const wrapper of [".claude/skills/night/SKILL.md", ".gemini/commands/night.toml", ".cursor/commands/night.md"]) {
      expect(existsSync(join(repoRoot, wrapper))).toBe(true);
      expect(read(wrapper)).toContain("domains/it/playbooks/night/SKILL.md");
      expect(read(wrapper)).not.toContain("benchmark-run");
    }
    expect(read("domains/it/playbooks/SKILLS.md")).toMatch(/- \*\*night\*\* \(`skill:night`\) \[judgement/);
  });
});

describe("last night's round in the night playbook", () => {
  const section = playbook.slice(playbook.indexOf("## How last night's round went"), playbook.indexOf("## Boundaries"));

  it("gives the round's page and the benchmarks page in the console, not as a slash command", () => {
    expect(section).toContain("http://localhost:7317/benchmarks/<round id>");
    expect(section).toContain("http://localhost:7317/benchmarks");
    expect(section).toContain("`serve`, and not a slash command");
  });

  it("offers to start serve when nothing answers on its port", () => {
    expect(section).toContain("offer to start it with `node mcp-server/dist/cli.js serve '{}'`");
  });

  it("reads the findings when giving the report", () => {
    expect(playbook).toContain("then what each free job found");
  });
});
