import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SANDBOX_SETTING_FILE } from "../secrets/vendor-files";

const repoRoot = join(__dirname, "..", "..", "..");
const read = (...parts: string[]): string => readFileSync(join(repoRoot, ...parts), "utf-8");

/** What a document that ships must not hold: a raised voice, a dash as punctuation, the words of how it was built, a home folder. */
function expectPlain(text: string): void {
  expect(text).not.toContain("—");
  expect(text).not.toMatch(/ - |–/);
  expect(text).not.toMatch(/\bP\d\.\d\b|\bFR-\d|\bSC-\d|\/home\/|\bthe (first|second|third|fourth) plan\b/);
}

describe("the guide on the sandbox", () => {
  const guide = read("docs", "guides", "sandbox.md");

  it("is listed with the other guides", () => {
    expect(read("docs", "README.md")).toContain("sandbox.md");
  });

  it("says what a session sees, writes and reaches, by sign-in", () => {
    for (const phrase of [
      "Read only:",
      "Writable:",
      "Absent: everything else, the rest of your home included",
      "is not there either: the CLI starts with an empty file of state of its own",
      "reads as empty and cannot be written, moved or removed",
      "The credential file of your model setting is never visible",
      "`withoutShipped`",
      "Nothing else is inherited",
      "On a key or a gateway the door is the key keeper",
      "`http://127.0.0.1:4100`",
      "nothing listens on a port of the machine for the session",
      "On the subscription Duncan holds no sign-in",
      "unread, to the vendor's hosts alone: `api.anthropic.com` and `platform.claude.com`",
      "`refusedHosts`",
      "the one file of the CLI's folder it writes",
      "`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`",
      "`ENABLE_CLAUDEAI_MCP_SERVERS=false`",
    ]) {
      expect(guide).toContain(phrase);
    }
  });

  it("says what a question of the console sees and writes, the third kind beside the two", () => {
    for (const phrase of ["A question of the console", "is a third kind", "sees what a session of the host sees and writes none of it", "the records that the hooks themselves write", "nothing is placed in a repository for it", "every session but a benchmark run and a question shares", "A question writes none of these folders, so this check does not run for it"]) expect(guide).toContain(phrase);
  });

  it("says how to install bubblewrap and tell that it works", () => {
    for (const phrase of ["sudo apt install bubblewrap", "Bubblewrap 0.8.0 or later", "models-status '{}'", "`full: this machine can build the sandbox, and the sessions Duncan starts run in it`", "`can build the sandbox: bubblewrap 0.9.0`", "`cannot build the sandbox: `", "`sandbox.finding`", "`finding` is set only on a trial"]) {
      expect(guide).toContain(phrase);
    }
  });

  it("says what a refusal looks like: the trial's sentence", () => {
    expect(guide).toContain(
      "This install is a trial of Duncan, since this machine cannot build the sandbox: <reason>. The workflow works here; what Duncan starts by itself, a model session, does not. The install becomes full once bubblewrap is installed. Install bubblewrap with: sudo apt install bubblewrap",
    );
    for (const phrase of ["`An install becomes full on Linux with bubblewrap installed.`", "`model-sandbox`", "the free jobs still run", "writes no record for them", "nothing is counted against the spending limit"]) expect(guide).toContain(phrase);
  });

  it("says that a session which is cut is ended outright, loses what it had not written and is counted at its cap", () => {
    for (const phrase of ["end everything inside the sandbox outright", "cannot write the last lines of its transcript", "records it at its cap", "What the session had written before it was cut stays", "`/var/tmp`", "`duncan-session-` with no numbers after it", "can be removed by hand"]) {
      expect(guide).toContain(phrase);
    }
  });

  it("says which of Duncan's records a session writes and which it cannot, with what that costs", () => {
    for (const phrase of ["`assistant/activity`", "`assistant/self-improving/reminder-uses.jsonl`", "`spending-limit.yaml`", "`assistant/tests`", "no longer refreshes the graph index", "remembers nothing from inside", "can read other jobs' command lines and folders there", "could make a job wait for nothing or let one start too soon"]) {
      expect(guide).toContain(phrase);
    }
  });

  it("has a section on the trial: what decides it, what it has and lacks, where it is said, and what makes an install full", () => {
    const section = guide.slice(guide.indexOf("## A trial"), guide.indexOf("## What the sandbox does not cover"));
    for (const phrase of [
      "the machine alone decides",
      "Nothing you or an agent write changes the answer",
      "A trial has the workflow:",
      "A trial lacks everything Duncan starts by itself, a model session:",
      "`models-status`: `sandbox.install` begins `trial: `",
      "`sandbox.finding` begins `This install is a trial: `",
      "one card in place of the form that starts a session",
      "`Not started` with the sentence",
      "To make the install full, install bubblewrap",
    ]) {
      expect(section).toContain(phrase);
    }
  });

  it("says in one sentence that the setting which ran sessions open existed until 1.0.14 and is no longer read, and offers no way to run open", () => {
    expect(guide.split(SANDBOX_SETTING_FILE)).toHaveLength(2);
    expect(guide).toContain(`Until 1.0.14 a file \`${SANDBOX_SETTING_FILE}\` at the root could run sessions outside the sandbox; it is no longer read`);
    for (const gone of ["## Running sessions open", "sessions: open", "does not endorse", "Every report then says open"]) expect(guide).not.toContain(gone);
  });

  it("says that a session with a reach is a view of its own, what it is shown and what that does not hold", () => {
    const section = guide.slice(guide.indexOf("## A session with a reach"), guide.indexOf("## Install bubblewrap"));
    for (const phrase of [
      "is a fourth view",
      "its built program (`dist`)",
      "`assistant/host/sessions/{id}/own`",
      "Nothing else of the install is there",
      "no settings, hooks, skills, agents or instruction files of any folder are read",
      "A link the session leaves in its own folder is followed by whoever reads there from outside",
      "the sign-in file is in the session's view",
      "Every shell command of such a session is asked",
      "A command you allow can print it",
      "goes to the service of the model",
      "can give it words to read",
      "A session without a reach reads the records of every session",
      "cannot be renamed or removed",
      "past 1,500 mounts no run starts",
    ]) {
      expect(section).toContain(phrase);
    }
  });

  it("says what the sandbox does not cover", () => {
    const section = guide.slice(guide.indexOf("## What the sandbox does not cover"));
    for (const phrase of ["Sessions you open yourself", "The night's free jobs", "A filter on system calls", "in its own words"]) expect(section).toContain(phrase);
  });

  it("is plain", () => expectPlain(guide));
});

describe("the guide on secrets", () => {
  const guide = read("docs", "guides", "secrets-and-checks.md");
  const section = guide.slice(guide.indexOf("## What the sandbox closes, and what stays open"));

  it("no longer says the three routes wait for a later release", () => {
    expect(guide).not.toContain("What waits for the sandbox");
    expect(guide).not.toContain("until the sandbox of a later release");
  });

  it("says the three routes are closed for the sessions Duncan starts and still open outside", () => {
    for (const phrase of ["closes all three", "reads as empty and cannot be written, whatever opens it", "saw each route refused", "still open to a session you open yourself and to the night's free jobs", "No setting runs a session Duncan starts outside the sandbox", "refused with the trial's sentence, and the ones that start none run"]) expect(section).toContain(phrase);
  });

  it("says what stays open, in plain words", () => {
    for (const phrase of [
      "What a session sends to the model service in its own words",
      "A flaw in the kernel",
      "The subscription's sign-in, within the session's own reach",
      "Whatever a session writes in its own folders",
      "On the subscription the door passes the connection on unread, so it cannot tell what is sent to the vendor's hosts or to which account there",
      "A file with a listed name that is made while a session runs is not hidden from it",
      "(a hard link) is hidden under its listed name only",
      "A file a package ships under a listed name, such as a test certificate, reads as empty inside",
    ]) {
      expect(section).toContain(phrase);
    }
  });

  it("says which of Duncan's own records a session may write, the registry of heavy jobs and the session's folder", () => {
    for (const phrase of ["`assistant/activity`", "A session's start no longer refreshes the graph index", "remembers nothing from inside", "could make a job wait or let one start too soon", "the price of counting heavy jobs across the whole machine", "removed when the session ends, or at the next session's start when its starter was killed"]) {
      expect(section).toContain(phrase);
    }
  });

  it("is plain", () => expectPlain(guide));
});

describe("the command reference on the sandbox", () => {
  const tools = read("mcp-server", "TOOLS.md");
  const section = (name: string): string => {
    const start = tools.indexOf(`## ${name}\n`);
    return start === -1 ? "" : tools.slice(start, tools.indexOf("\n## ", start + 1));
  };

  it("describes the sandbox part of models-status: full or trial, in the words the code answers with, and the old file no longer read", () => {
    const status = section("models-status");
    for (const phrase of [
      "`full: this machine can build the sandbox, and the sessions Duncan starts run in it`",
      "`trial: this machine cannot build the sandbox: <reason>. A trial has the workflow:",
      "It lacks everything Duncan starts by itself, a model session:",
      "`The install becomes full once bubblewrap is installed. Install bubblewrap with: sudo apt install bubblewrap`",
      "`An install becomes full on Linux with bubblewrap installed.`",
      "`can build the sandbox: bubblewrap 0.9.0`",
      "`would be refused: ` followed by the trial's sentence",
      "`This install is a trial of Duncan, since this machine cannot build the sandbox: <reason>. The workflow works here; what Duncan starts by itself, a model session, does not.`",
      "`<path> is no longer read, whatever it says: the sessions Duncan starts run in the sandbox, or are refused on a trial. It may be removed; Duncan leaves it in place.`",
      "**No setting opens a session.**",
    ]) {
      expect(status).toContain(phrase);
    }
    for (const gone of ["`sessions: open`", "does not endorse", "`open, outside the sandbox, by this install's setting`", "deny an agent's edit and write of it"]) expect(status).not.toContain(gone);
  });

  it("describes the sandbox part of the upgrade's report: the status's lines, the trial's finding and the old file left to the person", () => {
    const upgrade = section("upgrade");
    for (const phrase of ["**The sandbox part.**", "placed before `pending` and `notes`", "`finding` on a trial", "`This install is a trial: this machine cannot build the sandbox: <reason>.`", "first line of `needsOperator`", "The `oldSetting` line is in `needsOperator` too", "nothing removes the file", "Neither ever refuses an upgrade"]) {
      expect(upgrade).toContain(phrase);
    }
    for (const gone of ["does not endorse", "is open, so the sessions Duncan starts run outside the sandbox", "is wrong, so no session Duncan starts runs until it is mended"]) expect(upgrade).not.toContain(gone);
  });

  it("describes a benchmark run's record and a round stopped on a trial", () => {
    const benchmark = section("benchmark-run");
    for (const phrase of ["**The sandbox.**", "on a trial none starts", "`sandbox` (`sandboxed`, or `open` in a record of 1.0.14 or earlier and in the product's own tests) and `refusedHosts`", "`sandbox` at the round: `sandboxed`, `open` or `mixed`", "`stopped` set to the rule `model-sandbox` and the trial's sentence", "no record is written for a run that did not start"]) {
      expect(benchmark).toContain(phrase);
    }
  });

  it("describes the night's gate rule model-sandbox on a trial and what the night's report says of it", () => {
    const night = section("night-shift-run");
    for (const phrase of ["`model-sandbox`, on a trial, when this machine cannot build the sandbox", "`This install is a trial of Duncan, since this machine cannot build the sandbox: <reason>. ...`", "`model work was stopped earlier tonight by model-sandbox`", "the free jobs still run", "`mixed` for a job whose sessions differ"]) {
      expect(night).toContain(phrase);
    }
    const report = section("night-report");
    for (const phrase of ["a column `ran` after `outcome`", "`inside the sandbox`", "`open, outside the sandbox`", "`some inside, some open`", "`This night's sessions ran open, so no model job of tonight was sandboxed.`", "`Some of this night's sessions ran open and some inside the sandbox.`", "the door of the sandbox refused this host, which a session asked for: <host>.", "`jobs[].refusedHosts`", "which begins `This install is a trial of Duncan`"]) {
      expect(report).toContain(phrase);
    }
  });

  it("describes the console's first page and a start on a trial, and a review refused on one", () => {
    const serve = section("serve (web companion, tier 2)");
    for (const phrase of ["on a trial, in its place, one card: `This install is a trial`", "on a trial, the trial's sentence, is not an answer of this address"]) expect(serve).toContain(phrase);
    expect(section("review-change")).toContain("a trial, an install on a machine that cannot build the sandbox, with the trial's sentence");
  });

  it("names the old file once, only to say it is no longer read", () => {
    expect(tools.split(SANDBOX_SETTING_FILE)).toHaveLength(2);
  });

  it("holds no dash as punctuation in what was added", () => {
    expect(tools).not.toContain("— sessions run in the sandbox");
    for (const name of ["models-status", "upgrade", "benchmark-run", "night-shift-run", "night-report", "review-change"]) expect(section(name)).not.toMatch(/—/);
  });
});

describe("the agent rules on the sandbox", () => {
  const rules = read("domains", "it", "agent-rules.md");
  const line = rules.split("\n").find((candidate) => candidate.startsWith("The sessions Duncan starts run in a sandbox")) ?? "";
  const trial = rules.split("\n").find((candidate) => candidate.startsWith("On a machine that cannot build the sandbox the install is a trial")) ?? "";

  it("says in one line that sessions run in the sandbox and that a refused command is reported, not worked around", () => {
    expect(line).toContain("`docs/guides/sandbox.md`");
    expect(line).toContain("reports that and does not look for a way round");
    expectPlain(line);
  });

  it("says what an agent on a trial does when asked for something that starts a session, and that no setting opens one", () => {
    for (const phrase of ["the workflow works, and nothing Duncan starts by itself runs", "says that the install is a trial, why, and what makes it full", "in the words of `models-status`", "looks for no way round", "No setting runs a session outside the sandbox."]) expect(trial).toContain(phrase);
    expectPlain(trial);
    expect(rules).not.toContain(SANDBOX_SETTING_FILE);
    expect(rules).not.toMatch(/sessions: open|does not endorse/);
  });

  it("keeps the lines in the section about where models come from", () => {
    const start = rules.indexOf("## Where Models Come From and What Is Left to Spend");
    for (const kept of [line, trial]) {
      expect(rules.indexOf(kept)).toBeGreaterThan(start);
      expect(rules.indexOf(kept)).toBeLessThan(rules.indexOf("## Effort, Timeline, and Corrections"));
    }
  });
});

describe("what the guide on the sandbox says of grading", () => {
  const guide = read("docs", "guides", "sandbox.md");

  it("names the grading, the check of a task and the reading of the change among what runs inside", () => {
    const part = guide.slice(guide.indexOf("**Grading is no session**"), guide.indexOf("## Install bubblewrap"));
    for (const phrase of ["the grader's command", "`benchmark-task-check`", "what a run changed", "no sign-in", "no network", "Where the sandbox cannot be built", "2 GB", "200,000 files and folders", "120 seconds", "full disk", "laid anew", "lies in your home folder"]) expect([phrase, part.includes(phrase)]).toEqual([phrase, true]);
    expectPlain(part);
  });
});
