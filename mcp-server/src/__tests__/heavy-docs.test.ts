import { readFileSync } from "node:fs";
import { join } from "node:path";

/** What an agent that waits for a heavy job may do and what not, asked of the pages that say it. */

const repoRoot = join(__dirname, "..", "..", "..");
const read = (...parts: string[]): string => readFileSync(join(repoRoot, ...parts), "utf-8");

describe("the reference of heavy-run", () => {
  const tools = read("mcp-server", "TOOLS.md");
  const section = tools.slice(tools.indexOf("\n## heavy-run"), tools.indexOf("\n## ", tools.indexOf("\n## heavy-run") + 5));

  it.each([
    ["what limitMinutes limits", "| `limitMinutes` | number | no | How long the job itself may run, counted from its start and over all its shards, never the wait. None by default"],
    ["what timeoutMinutes limits", "| `timeoutMinutes` | number | no | How long one wait may last"],
    ["the exit of a run that was ended", "**Exit codes.** The job's own, 75 when it could not start (the wait timed out, or it can never fit), 124 when heavy-run ended the run"],
    ["the words of the waiting line, with an example", '(it has used no processor time for 7 min, it last wrote 7 min ago: "Ran all test suites.")'],
    ["a job whose heavy-run is gone", "the heavy-run that started it is gone and the job goes on: only the person ends it"],
    ["what is known to be over", "Jest did not exit"],
    ["when it is ended", "has used no processor time for half a minute"],
    ["what such a run is", "is no pass"],
    ["where a Jest is left as it is", "`--detectOpenHandles`, `--forceExit`"],
    ["that nothing else is ended", "Nothing else is ever ended"],
    ["that a job goes with its heavy-run", "the end of its terminal"],
    ["a heavy-run inside a heavy job", "`DUNCAN_HEAVY_JOB`"],
    ["that a slow leftover is ended with it", "such as one that only sends a little each second, is ended with it"],
    ["what of a last line is hidden", "shown as `(hidden)`"],
    ["that another workspace's line is not shown", "a job of another workspace than the reader's shows no last line"],
    ["an entry nobody watches", "nobody has watched it for"],
    ["a command that must outlive its terminal", "`setsid`, not `nohup`"],
  ])("says %s", (_name, phrase) => expect(section).toContain(phrase));
});

describe("the agents' rules on heavy jobs", () => {
  const rule = read("domains", "it", "agent-rules.md").split("\n").find((line) => line.startsWith("- **Heavy jobs run only through `heavy-run`.**")) ?? "";

  it.each([
    "Read what the `waiting` line says of a job you wait for",
    "a still job of your own you may end",
    "another's you tell the person about",
    "Jest did not exit",
    "`--detectOpenHandles`",
    "`waiting` line",
    "Exit 124: heavy-run ended the run, at its `limitMinutes` or because Jest did not exit",
    "summary names the failing tests",
  ])("say: %s", (phrase) => expect(rule).toContain(phrase));
});

describe("the guides", () => {
  it.each(["sandbox.md", "secrets-and-checks.md"])("%s says that a session reads the last line of other jobs too", (page) => {
    expect(read("docs", "guides", page)).toContain("the last line each of them wrote");
  });
});

describe("the command line's help", () => {
  it("names the limit and the exit of a run that was ended", () => {
    const line = read("mcp-server", "src", "cli.ts").split("\n").find((one) => one.startsWith("  heavy-run ")) ?? "";
    expect(line).toContain("limitMinutes");
    expect(line).toContain("124");
  });
});
