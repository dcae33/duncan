import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runHeavyGuard } from "../heavy/guard";
import { decide } from "../rules/decide";
import { loadRules } from "../rules/load";
import { momentCalls } from "../rules/moments";
import { fromPowerShell, shellLineOf } from "../rules/powershell";
import { EMPTY_MOMENT } from "../rules/record";
import { runScratchpadGuard } from "../scratchpad/guard";
import { decideSecretsGuard, runSecretsGuard } from "../secrets/guard";
import { treeRoot } from "./helpers/install-fixture";

/** A step of the PowerShell tool, judged as the same step in Bash is. */

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "powershell-step-"));
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
  mkdirSync(join(root, "workspaces", "home", "memory", "rules"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function decideOn(command: string, platform?: NodeJS.Platform) {
  const { rules } = loadRules({ rootDir: root, engineDir: treeRoot });
  return decide({ tool: "PowerShell", input: { command }, cwd: root, session: "session-1" }, rules, { rootDir: root, home: "/home/acme", ...(platform === undefined ? {} : { platform }) });
}
const reasonOf = (command: string): string => {
  const { decision } = decideOn(command);
  return decision.decision === "deny" ? decision.reason : `${decision.decision}, read as: ${fromPowerShell(command).command}`;
};

const MEMORY = "workspaces\\home\\memory\\a.md";

describe("a refused act of git", () => {
  it.each([
    ["plainly", "git push origin main"],
    ["by its Windows name", "git.exe push"],
    ["by a full path with the call operator", `& "C:\\Program Files\\Git\\cmd\\git.exe" push`],
    ["by a name in quotes", "& 'git' push"],
    ["by a name put together", "& ('gi' + 't') push"],
    ["with a backtick in the name", "g`it pu`sh"],
    ["after a semicolon", "Get-Date; git push"],
    ["on a line of its own", "Get-Date\r\ngit push\r\n"],
    ["on a line carried on", "git `\n  push origin main"],
    ["after two ampersands", "npm run x && git push"],
    ["after two bars", "npm run x || git push"],
    ["after a job in the background", "npm run x & git push"],
    ["in a pipe", "'x' | git push"],
    ["after an assignment", "$answer = git push 2>&1"],
    ["after an assignment with a type", "[string]$answer = git push"],
    ["in a block", "& { git push }"],
    ["in a condition", "if (Test-Path .git) { git push } else { 'no' }"],
    ["in the other branch", "if ($x) { 'no' }\nelseif ($y) { 'no' }\nelse { git push }"],
    ["in a condition's brackets", "if ((git push) -eq 0) { 'done' }"],
    ["in a loop over a list", "foreach ($name in 'a', 'b') { git push origin $name }"],
    ["in a loop of a pipe", "1..3 | ForEach-Object { git push }"],
    ["in a loop by its sign", "1..3 | % { git push }"],
    ["in a try", "try { git push } catch [Exception] { 'no' } finally { 'x' }"],
    ["in a switch", "switch ($x) { 'a' { git push } default { 'no' } }"],
    ["in a function", "function Send-It { param($x) git push }; Send-It"],
    ["in brackets", "Write-Output (git push)"],
    ["in a string", `Write-Output "done: $(git push)"`],
    ["in a here string", `Write-Output @"\ndone $(git push)\n"@`],
    ["in a block for a job", "Start-Job -ScriptBlock { git push }"],
    ["through Start-Process", "Start-Process git -ArgumentList 'push origin main' -Wait"],
    ["through Start-Process with a list", `Start-Process -FilePath git.exe -ArgumentList "push", "origin" -NoNewWindow`],
    ["through Start-Process by its alias", "saps git push"],
    ["through Invoke-Expression", `Invoke-Expression "git push"`],
    ["through its alias, in a pipe", "'git push' | iex"],
    ["through a script block made of a text", "[scriptblock]::Create('git push').Invoke()"],
    ["through .NET", "[System.Diagnostics.Process]::Start('git', 'push origin main')"],
    ["through cmd", "cmd /c 'git push'"],
    ["through cmd, two commands", "cmd.exe /c 'cd x & git push'"],
    ["through another PowerShell", "pwsh -NoProfile -Command { git push }"],
    ["through bash", "bash -c 'git push'"],
    ["through wsl", "wsl git push"],
    ["through an alias made on the line", "Set-Alias g git; g push"],
    ["with the rest given as it stands", "git --% push origin main"],
    ["after a comment", "<# git status #> git push # done"],
    ["with curly quotes", "& \u201cgit\u201d push"],
  ])("%s is refused", (_name, command) => {
    expect(reasonOf(command)).toContain("sends to a remote");
  });

  it.each([
    ["in a block", "& { git commit -m 'x' }"],
    ["after an assignment", "$hash = git commit -am wip"],
    ["with a message in a here string", "git commit -m @'\nAdd the \"view\"; it's done\n'@"],
  ])("a commit %s is refused", (_name, command) => {
    expect(reasonOf(command)).toContain("makes a commit");
  });
});

describe("a write to the memory", () => {
  it.each([
    ["Set-Content", `Set-Content -Path ${MEMORY} -Value 'x'`],
    ["Set-Content by position", `Set-Content ${MEMORY} 'x'`],
    ["Set-Content in small letters, with a colon", `set-content -path:"${MEMORY}" -value:x`],
    ["Set-Content by its whole name", `Microsoft.PowerShell.Management\\Set-Content ${MEMORY} x`],
    ["its alias", `sc ${MEMORY} x`],
    ["Add-Content", `Add-Content -LiteralPath ${MEMORY} -Value x`],
    ["Out-File in a pipe", `'x' | Out-File -Append ${MEMORY}`],
    ["Out-File with a shortened parameter", `Get-Date | Out-File -FileP ${MEMORY}`],
    ["Tee-Object", `Get-Date | Tee-Object -FilePath ${MEMORY}`],
    ["New-Item", `New-Item -ItemType File -Path workspaces\\home\\memory -Name a.md -Value x`],
    ["a redirection", `'x' > ${MEMORY}`],
    ["a redirection that adds", `Get-Date >> ${MEMORY}`],
    ["a redirection of everything", `Get-Date *> ${MEMORY}`],
    ["Copy-Item", `Copy-Item draft.md ${MEMORY}`],
    ["Copy-Item with names", `Copy-Item -Destination ${MEMORY} -Path draft.md -Force`],
    ["Move-Item", `Move-Item ${MEMORY} draft.md`],
    ["Rename-Item", `Rename-Item ${MEMORY} b.md`],
    ["Remove-Item", `Remove-Item -Recurse -Force workspaces\\home\\memory`],
    ["Remove-Item of the folder above", "ri workspaces -Recurse"],
    ["Remove-Item of a list", `del draft.md, ${MEMORY}`],
    ["Remove-Item fed by a pipe", "Get-ChildItem workspaces\\home\\memory | Remove-Item"],
    ["Remove-Item in a loop of a pipe", "gci workspaces\\home\\memory\\*.md | % { Remove-Item $_.FullName }"],
    ["Clear-Content", `Clear-Content ${MEMORY}`],
    ["a path joined on the line", "Set-Content (Join-Path 'workspaces/home' 'memory/a.md') x"],
    ["a path given a name", `$target = "${MEMORY}"; Set-Content -Path $target -Value x`],
    ["a path in a loop", `foreach ($file in '${MEMORY}') { Set-Content $file x }`],
    ["after a change of folder", "Set-Location workspaces\\home; Set-Content memory\\a.md x"],
    ["parameters in a table", `$given = @{ Path = '${MEMORY}'; Value = 'x' }; Set-Content @given`],
    [".NET, whole", `[System.IO.File]::WriteAllText("${MEMORY}", "x")`],
    [".NET, deleting", `[IO.File]::Delete('${MEMORY}')`],
    [".NET, by the file itself", `(Get-Item ${MEMORY}).Delete()`],
    [".NET, by a writer", `$out = [IO.StreamWriter]::new('${MEMORY}')`],
    ["a program", `python -c "open('workspaces/home/memory/a.md', 'w').write('x')"`],
  ])("by %s is refused", (_name, command) => {
    expect(reasonOf(command)).toContain('"memory-needs-a-yes"');
  });

  it("is refused by a path of Windows in each form", () => {
    const { rules } = loadRules({ rootDir: root, engineDir: treeRoot });
    for (const path of ["D:\\inst\\assistant\\memory\\a.md", "d:/inst/assistant/memory/a.md", "assistant\\memory\\a.md"]) {
      const { decision } = decide({ tool: "PowerShell", input: { command: `Set-Content '${path}' x` }, cwd: "D:\\inst", session: null }, rules, { rootDir: "D:\\inst", home: "C:\\Users\\ada", platform: "win32", settings: { off: [], faults: [] } });
      expect([path, decision.decision]).toEqual([path, "deny"]);
    }
  });
});

describe("a harmless step", () => {
  it.each([
    "git status --short",
    "git log --oneline -5 | Select-Object -First 3",
    `Get-Content ${MEMORY}`,
    `gc ${MEMORY} | Select-String -Pattern 'git push' | Measure-Object`,
    `Get-ChildItem workspaces\\home\\memory -Filter *.md | Where-Object { $_.Length -gt 10 } | Sort-Object Name | Format-Table`,
    `[IO.File]::ReadAllText("${MEMORY}")`,
    `Copy-Item ${MEMORY} draft.md`,
    `Write-Host "never run git push here"`,
    "Write-Output 'git push'",
    "# git push\nGet-Date",
    "<# git push #> Get-Date",
    "$text = 'git push'; $text.Length",
    "$table = @{ git = 'push'; other = 1 }; $table.git",
    "Set-Content draft.md 'a line' -Encoding utf8",
    "New-Item -ItemType Directory -Force -Path build | Out-Null",
    "Remove-Item -Recurse -Force build -ErrorAction SilentlyContinue",
    "if (Test-Path draft.md) { Get-Content draft.md } else { 'none' }",
    "$env:NODE_ENV = 'test'; node build.js 2>$null",
    "for ($i = 0; $i -lt 3; $i++) { Write-Host $i }",
    `ls | % { "$($_.Name): $($_.Length)" }`,
    "Get-Process | Where-Object CPU -gt 10",
  ])("%s is let through with nothing recorded", (command) => {
    expect({ read: fromPowerShell(command).command, ...decideOn(command) }).toMatchObject({ decision: { decision: "allow" }, events: [] });
  });
});

describe("a line that cannot be read", () => {
  it.each(["Write-Host 'open", "if ($x) { Get-Date", "Write-Host @'\nopen", "<# open", "Get-Date ("])("%s is handed on as it stands, let through and recorded as not judged", (command) => {
    expect(fromPowerShell(command)).toEqual({ command, unread: expect.any(String) });
    const { decision, events } = decideOn(command);
    expect(decision).toEqual({ decision: "allow" });
    expect(events).toContainEqual(expect.objectContaining({ kind: "cannot-judge", rule: "git-is-the-persons", step: "PowerShell" }));
  });

  it("is still refused for what stands before the part that cannot be read", () => {
    expect(reasonOf("git push; Write-Host 'open")).toContain("sends to a remote");
  });

  it.each(["& $git push", "Invoke-Expression $git"])("%s, whose program is only known when it runs, is recorded too", (command) => {
    const { decision, events } = decideOn(command);
    expect(decision).toEqual({ decision: "allow" });
    expect(events).toContainEqual(expect.objectContaining({ kind: "cannot-judge" }));
  });

  it("ends for any text, in no more time than a hook has", () => {
    const signs = ["(", ")", "{", "}", "[", "]", "$", "@", "'", '"', "`", "|", "&", ";", ",", ".", "::", "=", ">", "<", "#", "-", "a", " ", "\n", "if", "%", "git", "1"];
    let seed = 7;
    const next = (): number => (seed = (seed * 1103515245 + 12345) % 2147483648);
    const start = Date.now();
    for (let round = 0; round < 3000; round++) {
      const text = Array.from({ length: next() % 24 }, () => signs[next() % signs.length]).join("");
      expect(typeof fromPowerShell(text).command).toBe("string");
    }
    expect(typeof fromPowerShell("(".repeat(5000)).unread).toBe("string");
    expect(typeof fromPowerShell(`Set-Content a.md '${"x".repeat(200_000)}'`).command).toBe("string");
    expect(Date.now() - start).toBeLessThan(5000);
  });
});

describe("what the readers of a step are given", () => {
  it.each([
    ["git commit -m 'it''s done'", `git commit -m 'it'\\''s done'`],
    ["npm run x -- --only a,b", "npm run x -- --only a,b"],
    [`node cli.js keep '{\\"name\\":\\"x\\"}'`, `node cli.js keep '{"name":"x"}'`],
    ["Get-Content a.md 2>&1 | Out-Null", "cat a.md | cat"],
    ["Set-Location sub; npm test", "cd sub; npm test"],
    ["Start-Process npm -WorkingDirectory sub -ArgumentList test", "env -C sub npm test"],
    [`Remove-Item "$HOME\\old notes"`, "rm -r '~/old notes'"],
  ])("%s", (command, read) => {
    expect(fromPowerShell(command)).toEqual({ command: read });
  });

  it("is nothing for a tool that is no shell, and the line itself for Bash", () => {
    expect(shellLineOf("Write", { command: "x" })).toBeUndefined();
    expect(shellLineOf("Bash", { command: "git `date`" })).toEqual({ command: "git `date`" });
  });
});

it("calls a moment on a command", () => {
  const calls = (when: Partial<typeof EMPTY_MOMENT>, command: string): boolean => momentCalls({ ...EMPTY_MOMENT, ...when }, { tool: "PowerShell", input: { command }, cwd: root }, { rootDir: root, engineDir: treeRoot });
  expect(calls({ commands: ["npm publish"] }, "if ($ready) { npm.cmd publish }")).toBe(true);
  expect(calls({ commandPatterns: ["npm\\s+publish"] }, "npm publish")).toBe(true);
  expect(calls({ changes: ["docs/*.md"] }, "'x' > docs\\a.md")).toBe(true);
  expect(calls({ commands: ["npm publish"] }, "Write-Host 'npm publish'")).toBe(false);
});

const step = (command: string): string => JSON.stringify({ tool_name: "PowerShell", tool_input: { command }, cwd: "/work" });

describe("a secrets file", () => {
  const options = { home: "/home/acme", cliPath: "/cli.js" };
  it.each(["Get-Content .env", "gc api\\.env.local", "Copy-Item C:\\work\\api\\.env x", "Get-Content $HOME\\.ssh\\config", "gc $env:USERPROFILE\\.aws\\credentials", `[IO.File]::ReadAllText("C:\\work\\.env")`, "node x.js --env-file=api\\.env", "gc `.env", "Get-Content api\\.env; Write-Host 'open"])("is refused when it is named: %s", (command) => {
    expect(runSecretsGuard(step(command), options)).toContain('"permissionDecision":"deny"');
  });

  it.each(["Get-Content readme.md", "Write-Host environment", `node /cli.js env-names '{"project":"api","file":".env"}'`])("is not seen where none is named: %s", (command) => {
    expect(runSecretsGuard(step(command), options)).toBe("");
  });

  it("is found by any path of Windows, in Bash too, and a pattern that begins with a backslash is no path", () => {
    const onWindows = (command: string): string => decideSecretsGuard({ command, home: "C:\\Users\\Ada", platform: "win32" }).decision;
    for (const command of [`cat 'D:\\work\\.env'`, "cat /c/Users/Ada/.ssh/config", `cat "c:\\users\\ada\\.ssh\\config"`, "cat C:/Users/Ada/.ssh/config"]) expect([command, onWindows(command)]).toEqual([command, "deny"]);
    expect(onWindows(`grep '\\.env' notes.md`)).toBe("allow");
  });
});

describe("a heavy job", () => {
  const readPackage = () => ({ test: "jest" });
  const answerTo = (command: string): string => {
    const answer = runHeavyGuard(step(command), "/cli.js", readPackage);
    return answer === "" ? "" : (JSON.parse(answer) as { hookSpecificOutput: { permissionDecisionReason: string } }).hookSpecificOutput.permissionDecisionReason;
  };

  it("is refused, with a line said to be for the Bash tool", () => {
    const reason = answerTo("Set-Location api; if ($x) { npm.cmd test }");
    expect(reason).toContain("Run this with the Bash tool instead");
    expect(reason.split("\n")[1]).toBe(`node /cli.js heavy-run '{"command":["npm.cmd","test"],"cwd":"/work/api"}'`);
  });

  it.each(["npx jest", "cmd /c 'npm test'", "$out = npm test 2>&1", "Start-Process npm -ArgumentList test", "powershell -c 'npm test'"])("is seen in %s", (command) => {
    expect(answerTo(command)).toContain("heavy-run");
  });

  it("is let through where none stands", () => {
    for (const command of ["npm install", "Write-Host 'npm test'", "node /cli.js heavy-run '{\"command\":[\"npm\",\"test\"]}'"]) expect(answerTo(command)).toBe("");
  });

  it("is seen in Bash in a text handed to cmd, PowerShell or wsl", () => {
    const bash = (command: string): string => runHeavyGuard(JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: "/work" }), "/cli.js", readPackage);
    for (const command of ["cmd /c 'npm test'", "powershell -Command 'npm test'", "wsl npm test"]) expect(bash(command)).toContain("Run this instead");
    expect(bash("cmd /c 'npm install'")).toBe("");
  });
});

it("is refused a session scratchpad", () => {
  const answer = (command: string): string => runScratchpadGuard(step(command), "/work/.ai/scratch", ["/tmp"]);
  expect(answer("Set-Content /tmp/claude-1000/project/session/scratchpad/x.md y")).toContain("deny");
  expect(answer("Set-Content /tmp/x.md y")).toBe("");
});
