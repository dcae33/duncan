import { commandTarget } from "../utils/command-target";


/**
 * Command heads for the shapes that came back headless from the first backfill: a command opening
 * with a builtin and a separator, assignments and hops chained before the program, and subshells.
 */
describe("commandTarget heads past what opens a command", () => {
  const secret = "s3cr3t-TOKEN-value";

  it.each([
    // A bare builtin before a separator is the head, as the first segment's program.
    ["pwd; npx jest agent-event", "pwd"],
    ["ls; grep -n x file.ts", "ls"],
    ["uptime; nproc; ps aux", "uptime"],
    ["ls\ncat README.md", "ls"],
    // A change of directory joined to the next command is skipped, as before.
    ["cd /work/repo && npm test", "npm test"],
    ["cd /work/repo; git status", "git status"],
    ["cd '/work/my repo' && pwd; ls", "pwd"],
    // Environment assignments before the program, inline or as their own statement.
    ["NODE_OPTIONS=--max-old-space-size=4096 npx jest", "npx jest"],
    ["S=/tmp/scratch && cat $S/out.txt", "cat"],
    ["cd /work/repo && S=/tmp/x && D=/tmp/y && python3 $S/run.py", "python3"],
    ["S=/tmp/x; node $S/run.mjs", "node"],
    [`C=$(cat /tmp/auth/admin.txt); curl -H "Cookie: $C" http://localhost`, "curl"],
    // Subshells, groups and negations.
    ["(npm run check:ci > /tmp/out.log 2>&1; echo $?)", "npm run check:ci"],
    ["(cd shop-api && npm test)", "npm test"],
    ["{ git status; git log; } > /tmp/x", "git status"],
    ["! git diff --quiet", "git diff"],
    // A package runner's script is part of the head, so gates can be told apart.
    ["npm run check:ci 2>&1 | tail -20", "npm run check:ci"],
    ["cd shop-frontend && npm run --silent build", "npm run build"],
    [`npm run "$SCRIPT"`, "npm run"],
  ])("reads %j as %j", (command, head) => {
    expect(commandTarget(command).head).toBe(head);
  });

  it("keeps no text beyond the head, and hashes the full text", () => {
    const command = `TOKEN=${secret} && pwd; curl -H "Authorization: Bearer ${secret}" https://host`;
    const result = commandTarget(command);
    expect(result.head).toBe("pwd");
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(result.hash).toMatch(/^[0-9a-f]{16}$/);
    expect(commandTarget("pwd").hash).not.toBe(result.hash);
  });

  it("does not take a word after a separator for a subcommand", () => {
    expect(commandTarget("git; status").head).toBe("git");
    expect(commandTarget("make|tee log").head).toBe("make");
    expect(commandTarget(`git commit -m "a; b" && ls`).head).toBe("git commit");
  });
});
