#!/usr/bin/env node
/**
 * CLI wrapper for Duncan workflow tools.
 * Same Zod validation as MCP, zero schema overhead in context.
 *
 * Usage: node dist/cli.js <command> '<json-args>'
 *
 * Commands:
 *   create-spec     Create a validated spec file
 *   create-plan     Create a validated plan file
 *   claim-task      Claim an unblocked task
 *   update-status   Update task status
 *   complete        Complete a milestone
 *   init            Initialize a new project
 *   next-tasks      Available tasks of a milestone
 *   sync-conv       Sync codebase conventions
 */

import { readFileSync, readSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { commandEngine, commandEngineDir } from "./config-root.js";
import { workspaceContext } from "./workspaces/commands.js";
import { assertNotInEngine, engineDirForReading, layerWriteTarget } from "./workspaces/layers.js";
import {
  CommandError,
  initCore,
  claimTaskCore,
  updateStatusCore,
  completeCore,
  resolveMilestoneName,
} from "./commands/core.js";
import { handedIn } from "./handed-in.js";
import { LAYERS, missingFrom, missingPart, partNotUsed, partOf } from "./layers.js";
import type { CloseChecks } from "./tasks/close-checks.js";
import { writePlain } from "./utils/plain-write.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** What a part needs and the engine this command runs from does not hold. */
const missingHere = (part: string): string | undefined => missingFrom(dirname(fileURLToPath(import.meta.url)), part);

const hasPart = (part: string): boolean => missingHere(part) === undefined;

/** Why a command cannot run in this engine, in one sentence, or undefined when it can. */
function leftOut(command: string): string | undefined {
  const part = partOf(command);
  const missing = part === undefined ? undefined : missingHere(part);
  if (part === undefined || missing === undefined) return undefined;
  return `The command ${command} cannot run: ${missingPart(missing)}${missing === part ? "" : `, which ${LAYERS[part].name} needs`}.`;
}

/** Standard input read to its end. A pipe from another process can be non-blocking, where a read before the writer has caught up fails with EAGAIN instead of waiting. */
function readStandardInput(): string {
  const chunks: Buffer[] = [];
  const chunk = Buffer.alloc(65_536);
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    let count: number;
    try {
      count = readSync(0, chunk, 0, chunk.length, null);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EOF") break;
      if (code !== "EAGAIN") throw error;
      Atomics.wait(pause, 0, 0, 5);
      continue;
    }
    if (count === 0) break;
    chunks.push(Buffer.from(chunk.subarray(0, count)));
  }
  return Buffer.concat(chunks).toString("utf-8");
}

function parseArgs(): { command: string; data: unknown } {
  const args = process.argv.slice(2);
  const command = args[0];

  if (!command) {
    printUsage();
    process.exit(1);
  }

  if (command === "--help" || command === "-h" || command === "help") {
    printUsage();
    process.exit(0);
  }

  let data: unknown = {};

  // Accept JSON from argument or stdin
  if (args[1]) {
    try {
      data = JSON.parse(args[1]);
    } catch {
      console.error(
        `Error: Invalid JSON argument. Inline JSON breaks when it contains quotes, ` +
          `newlines, or shell metacharacters. Pipe the JSON via stdin ` +
          `(echo '<json>' | node dist/cli.js <command>) or pass it from a file ` +
          `(node dist/cli.js <command> "$(cat args.json)") for prose-bearing input.`,
      );
      process.exit(1);
    }
  } else if (!process.stdin.isTTY) {
    try {
      const input = readStandardInput().trim();
      if (input) data = JSON.parse(input);
    } catch {
      console.error(`Error: Invalid JSON on stdin`);
      process.exit(1);
    }
  }

  return { command, data };
}

function printUsage(): void {
  console.log(ownCommands(`Duncan CLI — Zod-validated workflow tools

Usage: node dist/cli.js <command> '<json>'
       echo '<json>' | node dist/cli.js <command>

Commands:
  create-spec     Create a spec file (requires: project, name, objective, actors, requirements, constraints, interfaces)
  create-plan     Create a plan file (requires: project, name, specRef, overview, phases)
  claim-task      Claim a task (requires: project, milestone, taskId; milestone may be a descriptive phrase, normalized to kebab-case)
  update-status   Update task status (requires: project, milestone, taskId, status)
  complete        Complete a milestone (requires: project, milestone; optional reader: { by, found }, who read the proofs and did not build the plan); a plan with looks left is built, and done on the person's yes through keep
  found-later     Record a fault found in a task that closed as proven (requires: project, milestone, taskId, by: later-task | second-reader | release-checks | person, missed: in one line, what the proof had missed, in the finder's own words and never the person's) — refuses a task that never closed as proven; or, in its second form, work in place of taskId: one line of at most 120 characters naming the work of the plan the fault lay in when it had no task, taken for a plan the project knows, open or closed; refuses both taskId and work, and neither; answers the record and the plan's figures (closedAsProven, foundWrong, withoutTask)
  history-move    Move headings and items of a project's file word for word into its history, one file a month (requires: project, file; optional take: headings or item lines as they stand, or ids; without take it says what could move)
  room-start      The lines the start of a session prints of the projects that have a page of now (now.md): the page of the project the folder cwd belongs to, else which projects have one, and each file over its size limit (optional cwd, limit: the most characters of the page); nothing where no project has the page
  looks           The plans whose looks wait for the person (optional project; startLines with limit, the lines the start of a session prints)
  checkpoint      Write or refresh the milestone's working-notes file (state/notes/{milestone}.md) from its plan and state, keeping the agent-written part (requires: project, milestone; optional handoff:true) — returns notesPath and changed; with handoff also records it and returns handoffId and a one-line resumePrompt for a fresh session
  resume          Start a fresh session on a milestone from its working-notes file: refreshes the generated part, records the resume (requires: project, milestone; optional handoff id from checkpoint's resumePrompt) — returns notesPath, nextAction, inProgress, handoff {id, found} or null, notesBehind (activity since the last checkpoint, so the agent-written part may be behind); an unknown handoff id is found:false, not an error; the notes themselves are read from the file
  init            Init a project (requires: name, vision, stack; optional workspace, default the instance's default workspace)
  milestones      List a project's milestones classified as active / completed / planned-not-started (requires: project, or all:true for every project of every mounted workspace) — read-only
  next-tasks      Available tasks of a milestone, the answer of the MCP tool get_next_tasks (requires: project, milestone) — read-only
  sync-conv       Gather codebase data for a convention review, the answer of the MCP tool sync_conventions (requires: project) — read-only; capturing session state is /wrap-up
  sync-history    Reconcile the milestone ledger (requires: project; optional confirm[] of milestone names to record from their plans)
  revert-milestone Mark a ledgered milestone reverted (operator-confirmed) (requires: project, milestone, reason, approved:true; optional date, defaults to today) — annotates the entry in place, deletes nothing
  validate        Detect cross-artifact drift (requires: project; optional copy, a working copy of the repository of shared pages; optional includeArchived to
                  withhold nothing) — read-only. Findings on plans whose milestones are done are
                  withheld from violations and returned under exempted with a count.
  review-plan     Draft-quality review of one plan (requires: project, plan) — read-only, JSON findings
  quality-gate    Scan a task's files for project.md-declared anti-patterns (requires: project, files[]; optional milestone+task to honour the plan's UI-work declaration) — read-only
  refresh-tokens  Re-read a design system's token source into its tokens.json snapshot (requires: designSystem; optional dryRun) — no-op when the source has not drifted
  refresh-graph   Derive the repo's knowledge graph into its regenerable index (no args; optional dryRun, force) — no-op when no source has drifted, drift report naming what moved when one has
  query-graph     Answer a question from the knowledge-graph index, ranked by path membership between seeds (requires: question; optional hops, topK, asOf) — read-only, prints text, honest no-match
  eval-run        Run the eval corpus against its surfaces, per-property verdicts and measured cost (no args; optional rows[] of row ids, date) — read-only, no model in the path
  eval-baseline   Record a run as the baseline, or list what has been recorded (optional list, id, date, rows[]; supersedes+reason required while a baseline stands) — immutable, superseded never edited
  eval-delta      Run a candidate and difference it against the standing baseline, regressions first, aggregate last (optional baseline id, date, rows[]) — read-only
  eval-mine       Turn recorded plan-drift events into draft eval rows, or a stated reason each cannot be one (no args; optional telemetryDb, blacklistThreshold) — read-only, proposes through the funnel and writes no rows
  routing-report  Digest over routed-run and escalation events: savings and escalation hotspots per skill, each figure with its basis (optional project, since, until) — read-only, malformed records counted as unknown
  set-model-tier  Declare a skill's model tier, refused without a green eval delta covering its rows (requires: skill, tier, delta path, approved:true; optional project) — operator-confirmed, logs the citation. With workspaces an engine skill is changed through its workspace copy, made on first use; legacy mode edits the playbook
  propose         Evaluate a batch of self-improvement candidates (requires: candidates[]; optional substrateFiles[], threshold, telemetryDb) — read-only, ranked approve-list
  apply-proposal  Persist one APPROVED proposal to its routed layer (requires: proposal, approved:true, date; optional project, workspace, replace:true to create a skill whose name another workspace holds) — confirm-before-persist
  record-funnel   Record a proposal-funnel event (requires: event, proposalType, dedupKey, date; optional telemetryDb) — creates the telemetry DB on first use
  record-question Record one operator question a session answered, with how well it was served (requires: question, date; optional timestamp, answeredBy, quality good|partial|poor|unanswered, project, note, sourceKind knowledge|code|none, gap true|false, closesGap ts of the gap it resolves) — appends to the personal questions store
  knowledge-scaffold Scaffold a project's knowledge base: knowledge/INDEX.md and _template.md when absent, plus a page and an index bullet per named topic (requires: project; optional topics[] of kebab-case names) — additive only, never overwrites a file; returns created, kept and updated
  knowledge-propose Save the pages a session wrote of what it learned, for one yes of the person's, writing nothing into the knowledge base (requires: project, pages[] of topic, answer, facts[] of says and source, optional title, aliases[], confusions[], connects[] of project and how, remove[], changed; optional leaveOut[] of topics, about for a new index): checks each page's form, that each source exists, that no text has the form of a secret and that no statement stands twice, and answers as proposal-save does, for shared pages with notAsDefaultBranch naming the sources that are not as the default branch has them; without pages it names up to five topics the knowledge base lacks, from the project's newest decisions
  brief           Make the text to hand to a subagent, at most 6,000 characters (requires: task, in words, or project, plan and taskId; optional role, the name of a persona): the role's brief, the task, the facts and skills that bear on it by the weighing of find, the conventions, the guide on writing for a text, the proof, and that it starts no agents — read-only, no model, printed as text
  find            Answer a question in plain words with the passages of the records that decide it, best first, each with file, line, kind, date and workspace (requires: question; optional project, budget default 3000 characters) — read-only, no model, reads the files as they are now
  knowledge-place Save the question for carrying a project's pages and decisions into docs/project/ of the repository of its code, or back, writing nothing until the person's yes (requires: project, to as repository or workspace; for the repository its name under codebases/, optional copy, topics and decisions, each a list or "all", neither setting only the line; for the workspace optional copy, withoutPages, asItIs; refused while the copy lacks what the default branch holds) — keep does it; never stages, commits or deletes
  knowledge-search Search knowledge pages by text and alias, ranked: hits with topic, title, page path, verified date and up to three matching Current truth or Common confusions lines, and the connected projects that may be told (requires: query; optional project, absent searches every project with knowledge/, limit default 3, budget default 1500 characters) — read-only, no model, compact JSON within the budget
  knowledge-drift Report which knowledge pages are stale against their repositories' git history since each page's verified commit: per page fresh, stale, untracked or unverifiable, per repository the commits and files that touched the page's paths (capped at 10, with a count), a missing repository or unknown commit as a status; a shared page is judged in its own repository by the fingerprint of its sources and names those that differ, and with copy as merging that working copy would leave them (requires: project; copy) — changes no file, index or branch (with copy git keeps the objects of the copy's files), no model; exit 1 only for a missing project
  benchmark-run   Plan, then run, a harness benchmark round (tasks[] of ids or a set name such as smoke, configs[], optional repeats default 3) — without planId it validates, writes the round plan with a token estimate (unknown until records exist) and the confirm line, and starts no agent; with the planId from that plan it runs every run in order against its configuration and writes one immutable record per run under assistant/benchmarks/runs/ with an instance file (domains/it/benchmarks/runs/ without one), the plan going to the benchmarks folder of the workspace holding its tasks, spending model tokens (requires: tasks, configs for a plan, or planId for a run); a configuration may start from a prepared folder (start), and compare {side, against, margin} writes into the plan which side has to win and by how many tasks; exit 1 on a missing or stale plan, unknown tasks or configurations, or a runs root under a repository — start only on the operator's explicit request
  benchmark-status List the benchmark runs that are live now (no input) — round, run, process group id and minutes elapsed, found from the agent.pid file each run keeps in its run directory; read-only
  benchmark-stop  Stop the live benchmark runs (optional run id to stop one) — ends each run's whole process group, SIGTERM then SIGKILL, so nothing the agent started survives; the interrupted run is recorded as interrupted and its round stops
  benchmark-report Report a benchmark round (optional round, default the latest; format text|json, default text; figuresOnly true for the figures without a word of the tasks) — for a round planned with compare the verdict, the winner of each task and the figures of both sides; per configuration the success rate, median tokens per success, median time and turns and error ratio; per pillar the delta against full as min, median and max with a not-separable mark where the per-repeat ranges overlap, a reused pillar naming its round; the claimed-success failures; and the round's tokens against benchmarkRoundBudgetTokens (AI_BENCHMARK_ROUND_BUDGET_TOKENS) or "no budget set"; read-only, exit 1 only for an unknown round
  benchmark-task-scaffold Write a code task from a closed plan task (requires: project, plan file name, task id, shippedCommit, base; optional repo, default duncan) — the instruction from the task's name and action, the hidden tests from the test files its verify names that exist at the shipped commit, the command from its verify, the harness at head and the codebase at the base; written into the benchmarks folder of the project's workspace, refuses to overwrite a task; starts no agent
  benchmark-task-check Check a code task measures something (requires: task) — runs its hidden tests at the base and at the shipped commit, in the sandbox a grading runs in, and writes assistant/benchmarks/checks/<task>.json with an instance file (domains/it/benchmarks/checks/ without one); verdict measures only when red at the base and green when shipped; exit 0 with the verdict whatever it is; starts no agent
  night-queue     Manage the night shift's queue (action add|list|remove) — add takes kind (benchmark is the only kind) and planId from a benchmark plan, optional note, refuses an unknown or stale plan and any other kind, and writes assistant/night-shift/queue/<id>.yaml; list prints pending and done entries; remove takes id; starts nothing
  night-skip      Skip a night (optional date YYYY-MM-DD, default tonight: today before 00:50, else tomorrow; optional reason; undo:true removes the skip) — writes skip/<date>.yaml, a second call for the same date reports it is already skipped; starts nothing
  night-weekly-override Raise the weekly ceiling the nights may use for the current seven-day window (requires: ceiling 0 to 1) — needs a usage reading on file from an earlier night or probe, refuses otherwise; the override ends with its window
  night-shift-run Run the night shift (optional dryRun) — refuses outside 00:50 to 07:30 local time unless dryRun, and on the subscription with ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, CLAUDE_CODE_USE_BEDROCK or CLAUDE_CODE_USE_VERTEX set; in order: skip check, snapshot before, on the subscription a one-line probe on the cheapest model for a usage reading (only when a benchmark plan is queued), queued benchmark plans (every run checked by the budget gate first), the standing free jobs, snapshot after, report — one job at a time, each recorded once under assistant/night-shift/nights/<date>/; dryRun plans and reports every job as would-run or would-skip and starts nothing; spends model tokens when a plan is queued — started by the scheduler entry, or by the operator
  night-status    List the live night (no input) — its date, the runner's pid and process group, minutes elapsed and its current job, found from the runner.pid each night keeps in its directory and verified by working directory; read-only, and benchmark runs started by hand are not listed
  night-stop      Stop the live night — SIGTERMs the runner, which ends the current job's whole process group, records the job as interrupted and writes its report; a runner still alive after 30 seconds is killed with its job's group; only a runner confirmed as the night's own is signalled, and benchmark runs started by hand are left alone
  night-report   Print a night's morning report (optional date YYYY-MM-DD, default the latest night; format text|json, default text) — first any change outside the night's own files from the before-and-after snapshots, then the usage at the start and the end, each job with kind, start and end, outcome, tokens, cost (notional only on the subscription) and the change in five-hour and weekly use, the skips with their rules, and the queue left; recomputed from the records, read-only (the runner writes the same into report.md and report.json); exit 1 only for a night with no record
  night-shift-install Print the Windows Task Scheduler commands for the night shift (no input) — create: a daily task named "duncan night shift" at 00:55 that runs wsl.exe -d <WSL_DISTRO_NAME> -- bash -l '<root>/scripts/night-shift.sh', the script that runs night-shift-run and appends its output to nights/runner-launch.log (in an install the action names the launcher at the root instead: bash -l '<root>/duncan' night, and the launcher hands night over to the script of the engine version in use), and delete: the matching remove; the action is kept under the scheduler's 261-character cap or the command refuses; paste into cmd, not PowerShell; runs nothing and creates no task; exit 1 when WSL_DISTRO_NAME is not set
  heavy-run      Run a heavy job (test suite, build, type-check, lint) sized to the memory left (requires: command as an argv array; optional cwd, kind test|build|typecheck|lint|other, timeoutMinutes default 30 for the wait, limitMinutes for the run itself, none by default, format text|json): a Jest or Vitest run is split into shards that fit and run one at a time, any other job waits until its estimated peak fits and runs whole; every running job is entered in the machine-wide registry; the job's output passes through and a summary follows; it always runs what it is given, and a whole suite of a project's package that passes is remembered as tests-for remembers its own, which a line on stderr says, or why not; exit is the job's own code, 75 when the wait timed out or the job can never fit, 124 when heavy-run ended the run, at its limit or after Jest said it did not exit
  tests-for      Pick the tests of a project's change, each with its reason, and with run run them (requires: project; optional files as paths from the project's codebases folder, since a commit, all, run, again, folder: a working copy to read, else the copies the tasks in progress name, else codebases; seen true alone marks the failed whole runs of the night as seen, on the person's word; started by the night, a run of all takes every working copy without a remembered whole pass, newest work first, inside the job's time): per package, the test files that changed, that reach a changed file through imports as the package's own Jest tells, that name a changed file nothing imports, or that a line of the project's test-map.yaml picks, how many of how many test files that is, the changed files no test was found for, and the heavy-run command line that runs them; the whole suite is picked when the map marks a changed file as shared, the configuration of the tests or the packages changed, more than half of the test files are picked, or all is given; the change is what differs from the files as they were when their tests last passed through this command, or from the last commit the first time; with run the picks go through heavy-run's own function, after the build the map names when a file it builds from is newer than the last build made here, and the exit code is the tests'; a pass keeps the state of the files, so the next call says what passed and when and runs nothing, unless again is given, which runs the last picks once more; a failure keeps the earlier state; a runner other than Jest is named and nothing is picked; a wrong map, an unknown project or one with no codebase is refused by name; the project's repository is only read
  env-names      The names an env file defines, and the host of a value that is an address, never a value (requires: project, file as a path from the project's codebase): a file outside the codebase, one that does not exist and one that does not parse as an env file are refused by name, a line that cannot be read by its number alone
  what-changed   Make the page that shows what changed in a project's code (requires: project, name kebab-case, title that states the outcome, lead of one to three sentences, repositories as a list of {folder, from, optional to} where folder is the codebases folder or one below it and from is the commit the change starts from, stops as one to seven of {title, before, now, code: a list of {file, from, to, optional repository, notes as a list of {line, say}, leftOut}}): the change is read from git, from the starting commit up to the ending one or, with none, up to the files as they are now (staged, unstaged and new files that are not ignored); any problem with the input (a file or lines that are not in the change, a note on a line the piece does not show, a stop without its before or now, words that name a task, requirement, criterion or milestone by its identifier) is reported at once and nothing is written; on success writes index.html and record.json under assistant/what-changed/{project}/{name}/ (replacing a page of that name) and answers with their paths, the counts of files and lines and of stops; reads git and never writes it, starts no model run, needs no network
  housekeeping   Inventory a project's leftovers for cleanup (requires: project; optional fetch default false, defaultBranch the branch to judge worktrees against before the usual candidates, format json|text default json): every worktree of every repository under codebases/<project> with a verdict (removable, contained, in-use, unmerged-work, unknown) and the exact git commands for the operator, merged local branches with no worktree, listening ports and Docker containers working from the project with their stop commands, and the Test data entries of the active milestones' notes; format text gives the cleanup list the wrap-up shows; read-only, runs none of the commands, and fetches only with fetch true
  product-classify Classify every file of a root (default the repo root) as engine, instance, neutralized or unclassified through engine-manifest.yaml: the tracked and untracked-not-ignored files (a plain walk when the root is not a git repository), counts per class, every unclassified path and any tie between classes (optional root, show[] of classes whose paths to list) — read-only, git ls-files only; exit 1 while any path is unclassified
  scan-personal   Scan a tree for personal and organisational identifiers and for secrets (optional root, default the repo root; engineOnly:true scans only the files the manifest classes as engine; format json|text, default json): the deny-list in .ai/deny-list.yaml of this instance (named patterns, caseSensitive and wholeWord options) plus built-in checks for private key blocks, token-shaped strings and password assignments; each finding is file, line and pattern name, never the matched text; exit 1 on any finding — read-only
  export-product  Build the product tree from this repository into a target directory (requires: target; optional dryRun default true, overwrite default false): copies every engine path, writes the neutralized files from their templates or section rules, rebuilds the skills map from the exported playbooks, creates the ships-empty folders, writes .ai/setup-state.yaml marked incomplete, then runs the personal-data scan on the result and fails on any finding naming the files; a dry run prints the file plan and a preview of the scan and writes nothing; refuses a target that is inside the source tree's own files or already holds files (unless overwrite, which never deletes); never runs git; exit 1 on a refusal or a finding
  workspace-init  Create a workspace (requires: name kebab-case, sphere a free label such as work or life, boundary never-leaves|may-sync; optional path relative to the root, default workspaces/{name}, and description, one line): writes the folder skeleton and workspace.yaml, adds the workspace to instance.yaml (created with this workspace as the default when absent), refuses a name already listed and a folder that is not empty,, and prints the git init command for you to run (it runs no git)
  project-move    Move a project's folder to another workspace (requires: project, to, a mounted workspace; optional apply, default false, which only reports): with apply the folder moves from its workspace's projects folder to the target's as one move inside the root and nothing else is written; refuses a project not found, one held by two workspaces, a target not mounted, the project's own workspace, a name the target already holds, and a never-leaves project into a may-sync workspace (no override); answers with the files, the live files that still name the old path with their lines and the path that resolves now, mentions in record folders counted per folder, and the git lines to run in the two workspace repositories; rewrites no mention, runs no git, deletes nothing
  workspace-unmount Take a workspace out of instance.yaml (requires: name; optional default, the new default, required when the unmounted one is the default): the folder and everything in it stay on disk untouched; refuses an unknown name, the last mounted workspace, the default without a new default and a new default that is not mounted; removes the generated wrappers of its skills and reports them (removedWrappers), the projects no longer reachable, and the live files of the workspaces that stay and of the root that still name a path under the folder, with their lines (mentions in record folders are counted, never listed); rewrites nothing, runs no git, deletes nothing but those wrappers
  workspace-mount Mount a workspace folder that exists inside the root (requires: path; optional default true to make it the default): validates its workspace.yaml, adds it at the end of the order; refuses a missing folder, a missing or invalid workspace.yaml, a name or path already mounted and a project name another mounted workspace holds; writes the wrappers of its skills and reports them (writtenWrappers); creates and deletes nothing, runs no git (workspace-init creates a workspace)
  tools-install   Declare and install the packages of a workspace's tools (optional: workspace, default the default workspace; add, an array of registry package names each with an optional @version or range; dryRun, default true): the dry run answers the package file (workspaces/{ws}/package.json, made when absent with a name, private true and empty dependencies), what it declares, what would be added, the package manager's command line and folder, and whether the rule node_modules/ is in the workspace's .gitignore (present, would-add, would-create), and writes and runs nothing; with dryRun false it makes the file and the rule, runs the package manager once in the workspace and lists each declared package with its installed version; refuses an unknown workspace and a name that is an option, a path or an address before anything runs, exit 1 with the package manager's last lines when it fails; nothing else ever starts it, and it needs the package registry
  browser-check   Say whether the one supported browser driver (playwright-core) will start a browser in a workspace (optional: workspace, default the default workspace): the driver's presence and version in the workspace's node_modules, each browser build the driver's own installer names in its dry run with its folder and whether the folder exists, ready (the driver is installed and every build is present) and next, the command lines that make it ready (the tools-install line when the driver is missing, the browser-install line when a build is missing); reads only, writes nothing and starts nothing but the driver's dry run; exit 1 for an unknown workspace
  browser-install Fetch the browser builds of the workspace's copy of the driver, by the driver's own installer (optional: workspace, default the default workspace; dryRun, default true): the dry run answers the driver, the builds and the command line, and starts no install; with dryRun false it starts the installer once from the workspace's node_modules and answers as browser-check does; the download goes to the driver's own cache, never into the workspace; refuses an unknown workspace and a workspace without the driver (the message gives the tools-install line), exit 1 with the installer's last lines when it fails; nothing else ever starts it, and it needs the network
  workspaces      List the mounted workspaces (no input): mode instance|legacy, the default, and per workspace its sphere, boundary, path and project count, plus any project name held by two workspaces, and the engine in use (its folder, version and layout root|own-folder, and the release version and commit its release.yaml names when it has one); read-only
  release-build  Build the release archive from a product tree into a target folder outside it (requires: target; optional tree, default the root, dryRun default true, trial default false, workDir; or walk, the path of an archive, optional keep: that archive is used once in a temporary install as a newcomer would, from install-init to a finished plan, and the exit code is 1 when a step is wrong): the steps are gates, each stopping the build and naming itself: tree (no uncommitted change, and the current commit carries the tag v plus the version of mcp-server/package.json), export (export-product with the personal data scan, the deny list being this instance's), install (npm ci) and build in a working folder, suite (the exported tree's tests as one heavy job through heavy-run), stage (the built command and the production packages in, the source and the development packages out), then release.yaml, duncan-{version}.tar.gz and its .sha256 file in the working folder, and walk (the archive is used once in that way, with the network off where the system allows, and engine-verify must find the engine folder unchanged; a wrong step stops the build, and so does one not tried that this system could try); only a passing archive and its checksum file are copied into the target; trial skips the tag and clean-tree checks and names the archive and the record as a trial; a dry run lists the steps and what each writes and writes nothing; reads git and never writes it, never tags, commits, pushes or uploads; the answer carries a review field (no review on record, or the last review and whether the files of the tree are the ones it read; it never stops a build), a waiting field when plans of the tree's project wait for the person's looks (it never stops a build either) and ends with the commands to publish the two files; needs the package registry, and nothing it produces does
  install-init    Make the folder that holds this engine an install (requires: name kebab-case, boundary never-leaves|may-sync; optional sphere, default the name, and description): run from the command inside engine/{version}/ of a folder with no instance.yaml, it writes instance.yaml with the engine version and every shipped migration recorded, the first workspace, config.json from the engine's template, the folders the product ships empty, a .gitignore for an install, a setup state marked incomplete so the first-run steps apply, and the generated files of every supported host; refuses a folder that holds an instance.yaml or an mcp-server folder and a command that does not sit in engine/{version}/; writes nothing inside the engine folder, runs no git and prints the git command that would make the folder a repository
  migrate-instance  Turn an instance with the engine at its root into an install in a new folder (requires: from, the old root, or a staging copy of it; optional dryRun default true, check, placements, report, livedAt, the absolute path the instance lived at when the source is a copy, keepName, true when the new folder keeps its own name at the switch): run from the command inside engine/{version}/ of the new folder, which holds an unpacked release archive and no instance.yaml; the default is a dry run that gives every file of the old root one answer (engine, changed engine, left by the release's rule, generated, copied or carried to its destination, left behind with its reason), lists the trees copied whole, the content written new, the changed engine files by folder, the placements and the conflicts, and writes nothing; a file that matches no rule stops the plan and is named; refuses a new folder that already holds an instance.yaml unless the receipt of its own unfinished run lies there, an old root that is not an instance with the engine at its root, a new folder inside the old root or the other way round, a livedAt that is not an absolute path or that lies inside the new folder or holds it, a keepName that is not true or false, and an engine folder with no release record; placements are a list of {path, destination} or {path, leave} (a reason) or {settingsEntry, leave}; report names a file outside the old root that receives the full plan; reads the old root and never writes it, never writes inside the engine folder, runs no git
  engine-verify   Compare an engine folder with the release record at its top, release.yaml (no input): the folder the command sits in when it lies in the root's engine folder (so a later version is checked before the upgrade), the folder in use otherwise; reports the folder, inUse (whether it is the one instance.yaml records), recorded (that version, in an install), the version and commit the record names and the missing, changed and added files, exit 0 when the folder equals the record and 1 when it does not; where the engine folder has no record (the engine is the root, or a checkout) it says there is nothing to compare with and exits 0; read-only
  layers          List what the instance is made of (optional kind, items:true): per layered kind (conventions, skills, personas, design-systems, eval-rows) the layers in reading order with counts, the names a layer replaces, retired names, clashes, the write target and what waits in an old location; for benchmark data, run and check records, the launch registry and the settings the places read and what waits beside them; read-only
  where           Print a project's folder and workspace (requires: project); read-only; a name held by two workspaces is a conflict, never resolved by picking one
  boundary-check  Scan a may-sync workspace for work data (requires: workspace; optional format json|text, default json): the names of projects in never-leaves workspaces as whole words, plus the patterns of .ai/deny-list.yaml; each finding is file, line and pattern name, never the matched text; refuses a never-leaves workspace; without a deny-list only project names are checked and the result says so; read-only, exit 1 on any finding
  upgrade         Bring this instance up to the engine version of the working tree (optional dryRun, default true): compares mcp-server/package.json with the engine version recorded in instance.yaml (an instance that recorded none reads as 0.9.0), refuses a tree older than the record, lists the pending migrations with the file operations each plans and the UPGRADE.md notes of every version in between, and with dryRun false applies the migrations in order, recording each id as it finishes and the version once all did; states the git command that keeps a checkpoint branch before applying, and after it lists what changed and what needs you; never runs git and never commits; in an install it is run from engine/{version}/ and reads the notes there, is refused (nothing written) from any other place or a folder not named after the version, lists willWrite, the live files that name the old engine folder (stale, records) and later versions unpacked (newer) and, where stale is not empty, correctWith, the line that corrects them with engine-paths; the applied run writes the init files, host settings and wrappers itself and leaves out every git line where the root is no repository; every report holds sandbox, the part models-status shows (whether the install is full or a trial, whether this machine can build the sandbox, what the next session would be, and the old file that ran sessions open where it is still there) with a finding before anything is applied on a trial, and the finding and the old file first in needsOperator: they are findings and never a refusal to upgrade; exit 1 on a refusal or a failed migration
  engine-paths    Show the pointers in every file of each workspace and in your own agent files that name an engine folder other than the one in use, each with what it becomes and text, the line it stands on cut to 200 characters (optional dryRun, default true; optional leave, a list of files from the root this run does not rewrite, refused when one holds no mention); with dryRun false rewrite those whose target exists in the engine folder in use, in a note (markdown in a workspace) without the version, as engine/{path}, also where the note names the folder in use, name the others under left, among them a mention that names the folder and not a file in it and every mention of a file in leave, and never change a record (a research folder and a file with a date in its name among them), a root file or an engine file; where the engine is the root nothing is to correct
  engine-drift    List where this instance's engine files differ from the product version it last merged (optional ref, default the product remote's next branch; remote, branch): engine files that differ or are missing, engine files only here, and the neutralized files separately as expected divergence, by git blob id with read-only git; a missing product ref is reported as unknown, not as a failure
  knowledge-gaps  List the open knowledge gaps from the questions store, grouped by project: asks flagged as a gap, answered from code or not at all, or judged unanswered, that no later record closes (optional project, since YYYY-MM-DD) — read-only; a missing store lists nothing
  snapshot-metrics Append one dated record of the approved metric sources — corpus health, questions asked, graph size, tests, portfolio validate, cumulative effort, routing, ledgered milestones, usage (the governor's figures for the week and cumulative totals, after importing new transcripts) — each read in isolation, unreadable ones named (optional trigger on-demand|complete|wrap-up; backfill:true derives history from recorded baselines, idempotent) — the tracked series at assistant/metrics/snapshots.jsonl
  usage-report    Where agent work goes, from the agent-event store: hotspots, rediscovery, cost, images, subagents, steps, quality, context (the governor's baseline figures), hours (agent and attended hours per project from the stored events), review (data points due for keep or drop) — each figure with its basis (measured, estimated or unmeasured), each section capped (optional project, milestone, task, since, until, section, limit default 10, sinceDays, format json|text, noImport) — imports what is new first and reports how long that took; read-only otherwise, run on demand
  review-data-point Record the operator's keep or drop of a data point due for review (requires: name, decision keep|drop; optional reason, date default today) — appends to the tracked assistant/metrics/data-point-reviews.jsonl; keep moves the next review 60 days on, drop takes it out of capture and reports from then on; refuses a name the registry does not hold and a drop of a field every event needs
  import-transcripts Import new host transcript records (Claude Code, ~/.claude/projects) into the agent-event store at assistant/metrics/agent-events/ — one event per tool call plus session and subagent boundaries; incremental and idempotent (optional dir, dryRun, since) — reports files read, events written, messages deduplicated, lines skipped, coverage window and pruned gaps per directory, duration; on demand only, no hook runs it
  unblacklist     Clear a repeat-rejected dedup-key's blacklist (operator-confirmed) (requires: dedupKey, date, approved:true; optional telemetryDb)
  recall          Print the relevance-scoped memory index — global core alone, or global + a project's memories (optional: project; titles:true prints the global core as titles that fit a session-start hook) — prints markdown, not JSON
  record-use      Record a use of an accreted item; bumps use-count, logs a usage event, reports promotable (requires: target, date; optional threshold, scope)
  promote         Promote a provisional item to established (operator-confirmed) (requires: target, date, approved:true)
  skills-map      Rebuild the derived skills map index (optional: skillsDir, an explicit folder to index). With workspaces, writes the instance's map of the engine's playbooks and each workspace's skills to assistant/skills-map.md, and rebuilds the engine's own index only where the engine is the root; legacy mode rebuilds domains/it/playbooks/SKILLS.md
  flag-similar    Flag existing skills similar to a candidate (requires: candidate{name,description,dedupKey}; optional skillsDir, threshold) — read-only
  retire          Retire a skill + remove its wrappers (non-destructive, the retire half of decay) (requires: target, date, approved:true; optional reason, project, workspace). With workspaces, a workspace's own skill is archived in its skills folder and an engine skill gets a retired marker in a workspace, nothing in the engine moving; legacy mode archives the playbook
  sync-wrappers   Regenerate every host's wrappers from the instance's skills, the engine's playbooks and each workspace's skills (idempotent); removes a wrapper that carries the generated marker when its skill no longer resolves (a retired skill, an unmounted workspace's skill) and never one without the marker; reports the wrappers written, the wrappers removed (removed) and any name two workspaces hold (clashes)
  settle-clash    Record which workspace wins a skill name two workspaces hold, in config.json at the root (requires: kind (skills), name, winner, approved:true); refused when fewer than two workspaces hold the name or the winner does not hold it; settling a name again replaces its record; sync-wrappers then reports the clash as settled
  gen-init-files  Regenerate the per-LLM init files (AGENTS.md, GEMINI.md, .cursorrules, copilot-instructions.md) from domains/it/init-source.md and the host's settings file from the engine's template, and in an install the launcher duncan at the root (idempotent), and the way to the rules in every repository and worktree under codebases/, for a session started there by mistake: the files CLAUDE.local.md and .claude/settings.local.json, which git is told to leave out; reports the files written, the codebases that could not be given theirs with the reason, and the host settings (an existing settings file with entries of its own is left as it is, and those entries are listed as waiting for the migration)
  gen-stats       Regenerate docs/feature-map/stats.json from the repo and inject the figures into the feature-map page (no args) — idempotent
  gen-dashboard   Render project state into self-contained HTML under assistant/dashboard/ (optional: project) — read-only, regenerable
  serve           Start the local companion server, live-rendering project state (optional: port, default 7317) — long-running; localhost-only unless hostNetwork in config.json opens it to paired devices of the home network, encrypted; with hostProgram in config.json another program of this machine runs it: every address asks for the pass in the file the setting names, and no link is printed
  host-service    Print the description of a systemd service for the host of this install, with the lines that put it in; it installs nothing
  devices         The paired devices of the host (optional: action list|remove|remove-all|shut, default list; device, the id or name, with remove); shut also closes the way from the network; it shows no code
  devices-code    Show the code that pairs a device, to a person in their own terminal only (optional: reopen:true, which opens a shut way again)
  annotate-proxy  Front an already-running dev server, injecting the selection overlay so the operator can point at an element and say what is wrong with it (requires: alias from the launch registry, or target origin + project, project alias the marks belong to; optional port, default 7318) — long-running, localhost-only, never modifies the project it proxies
  launch-ui       Print the prepared commands that put a project's frontend behind the annotation proxy — dev server, then proxy (requires: alias from the launch registry; optional proxyPort) — read-only, prints and never runs them
  marks           Read what the operator marked in the browser, each rendered ready to act on (optional: id to name one, clear:true to delete) — read-only unless clearing; no directory to remember
  loop-metrics    Is-it-helping digest over telemetry: proposal funnel rates, promotion/usage totals, top violations (optional: telemetryDb) — read-only
  memory-scan     What needs compacting in a workspace's memory and whether a run is due (optional workspace, dueLine) — read-only, starts no model
  memory-compact-check Check a compaction plan and print what would be refused (requires: workspace, plan path or object; optional firstPass) — read-only
  memory-compact-apply Apply a compaction plan to one workspace: refuses the whole plan if anything is wrong, leaves anything major unapplied, commits inside the workspace (requires: workspace, plan path or object; optional firstPass)
  memory-fold     Count a workspace's logged rule uses into the use count and last-used fields of its kept files and commit once inside the workspace, with no model (requires: workspace) — not a compaction run, never makes a workspace due
  proposal-save   Save what the person will be asked to keep, writing nothing else (requires: kind, input): kind learned takes what apply-proposal takes, established what promote takes, retired-skill what retire takes, rules-settings what rules-set takes, each without approved, repository-hook takes repository and action put|take-out, for git's own check of each commit message there, and hand-over-allowance takes action allow|take-back, workspace and receiver, a name in handOver of config.json; refuses what its keeping would refuse, and answers the proposal's name, its mark, the text to show the person and the command that keeps it
  rules-propose   Propose a rule the person gave, or a change of one, and save it for their yes, writing nothing into the memory. A new rule takes the fields of its record (requires: name, rule, level always|moment|checked, given-by, given-on, reason in the person's words; when for a moment; check, acts and instead for a check; optional: applies, lets-through, workspace or project, why-not-stronger, how-it-differs). A change takes changes with the rule's name, the fields that change or taken-away:true, reason, given-by and given-on. Names each fault with its field, names a rule that says the same, tries the rule on the past four weeks' sessions on this machine, and answers as proposal-save does
  rules-signs     Count signs in the messages of the past weeks' sessions on this machine, before a rule names one, read only (requires: at least one of words, phrases, signs, patterns, each a list under the limits of a rule's check; optional: weeks (4), records, the folder of the host's records when not your own, sample, a number): for each sign in how many of the person's own messages and of the agent's to them it stands, and on how many days; says what was left out, could not be read or was not reached in time; sample gives the session, day and line of that many messages taken as the person's, to be looked at, and never a word of one
  rules-move-check Check the plan of a move of the rules a workspace keeps today into records (requires: plan, its path), read only: refuses, naming the line, a rule left out or listed twice, a record that does not read or takes a name that is there, a line whose words change without both versions, and a file of another workspace; answers with the count before and after, those let go with nothing in their place among them, each bullet the plan lists nowhere, and for each record held by a check what it would have done in the past weeks
  rules-move-save Save one group of such a plan for the person's yes (requires: plan, its path; group): runs the check first and answers with name, mark, the text to show the person whole and the keep command; refuses a group too long for one question, and one whose rule goes before the rule that says the same is kept; writes nothing into the memory
  rules-move-back Save the taking back of a kept group for the person's yes (requires: group; optional workspace): answers as rules-move-save does; its keeping puts the group's files back as they were and removes its records, and is refused when one of them changed since; the same command puts back a move that stopped halfway
  rules-note      Write down what the person said of a rule, beside what code counted (requires: rule, what in-the-way|broken|looked-at; optional place, session): the rule, the day and the session, never the words; changes no rule and asks nobody, refuses a name that fits no rule
  hand-over       Make a request to another install, mask it and save it for the person's yes; nothing leaves (requires: receiver, a name in handOver of config.json; project; wanted; done, what done would look like; allowed, answer-only|work-with-a-yes; optional pieces, each {text, source, writtenBy asker|other}; pointedOut, names the person saw, which go onto the project's masking.yaml; instead, the name of the proposal made again): answers name, mark, text, to show the person as it stands, and keep, the line to run after their yes
  hand-over-in    The requests of the places this install takes from (handOver.takesFrom), listed, or one shown whole (optional: from, id); read-only
  hand-over-answer  Save a result for one of those requests for the person's yes; nothing leaves and nothing is masked (requires: from, id, project, the one the work was done in, outcome done|refused|needs-an-answer|failed, text; optional files, plain names, doneOutside, instead): answers name, mark, text and keep, as hand-over does
  hand-over-back  The results of this install's receivers with their stand-ins as they are (no input), the files that are not taken and why, and the tables past their time
  hand-over-open  For the person, at a terminal, never for an agent: one result with the real values and the stand-ins the table does not know (requires: id; optional close, true to end the request and delete its table)
  keep            Keep a saved proposal on the person's yes to its text (requires: name, mark, approved:true): does what the command of its kind does and closes it; refuses one that changed after it was shown, was kept already or is not there
  rules-set       Change the owner's settings for rules in rules-settings.yaml, one change a call (requires: action off|on, rule): says the setting before and after and writes it, keeping a person's other lines; refuses the guard of that file, the sandbox and the protection of secrets, a name that fits no rule, a folder that is no repository and a file that cannot be read, writing nothing
  rules-called    The whole list of the rules the last step of a session or subagent called, when more applied than a hook's text could name (requires: listener, as the hook's text gives it): each rule's name, line and file; read only
  rules-status    The status of the rules, read only (optional short): the rules by level and by where they come from, the ones that are off, the files that could not be taken with their reasons, for each rule how often it applied, was said, stopped a step, was broken and was in the way, for the past four weeks and in all, what that proposes, what code cannot see, whether this host holds them, asked of its hook, and where they reach: the codebases with their pointers and the repositories with the hook for commit messages, each looked at now; short prints only the lines a session's start says, or nothing: that the rules hold nothing here and why, the rules for the main session alone, what is off or unreadable, what changed in the sheet since the session read it, which it then makes again, and the codebases that came since, which it gives the way to the rules
  memory-recall-eval Plan, then run on confirm, headless sessions that test whether memory reaches a session (requires: workspace; optional model, repeat, confirm) — spends model tokens only with confirm
  review-change   Plan a review of a change, then run it on confirm, one sandboxed session that reads the change in a copy of the repository and answers with findings, or show a record (requires: project, from, model; optional repository, paths, spec, plan, milestone, confirm; or project with show, true or a record's name, or with page, the same, for the page of a review with marks and its address in the console) — spends model tokens only with confirm
  review-answer   Save the person's answer to the page of a review with marks, for their yes (requires: project; review, the record's name; answer approve|send-back; with send-back for fault|changed-wish and words; optional words with approve; title and text only where the reviewer's words cannot be used) — answers name, mark, text, to show the person, and keep, the line to run after their yes; writes no answer itself
  models-setup    Set where this install's models come from and test it with no model run (requires: signIn subscription|key|gateway; credentialFile, the path of a file outside the install that only you can read, for a key or a gateway; optional workspace whose modules.yaml holds the shared part, address, credentialKind bearer|api-key, names {light, standard, frontier}, and for a gateway nameHeader, the header a session's name goes in, and takenOut, further headers no session may send, both kept when not given) — a gateway's address is shown first and trusted only with confirm set to it; writes the models key of config.json when the test passes and lifts a hold
  models-limit    Set the spending limit of an install that pays per use: the dollars per month, per day and per session, and the share at which it warns (optional month, day, session, warnShare; the first time month, day and session are all needed; the others keep their values) — shows the old and the new amounts side by side and writes spending-limit.yaml only after a person types yes in a terminal; refuses, changing nothing, with no terminal or when CLAUDE_CODE_CHILD_SESSION says an agent runs it, and answers with the line to run
  models-status   What the next model session would use, one line each: the sign-in, the address, the credential file, the model names, a hold, and the names of variables here that a session does not get, and the sandbox (whether the install is full or a trial, what a trial has and lacks and the line that makes it full, whether this machine can build it with bubblewrap's version or the reason it cannot, what the next session would be, and that the old file that ran sessions open is no longer read where it is still there); on a key and a gateway also the limit's amounts, what is spent and left today and this month, what sessions with no end hold and the warning (optional check true: asks a gateway for its key's budget) — read-only, starts nothing and sends nothing unless check is given
  scan-stale      Flag stale decay candidates from skill/memory frontmatter (requires: date; optional skillsDir, memoryDir, provisionalTrialDays, stalenessDays); with no skillsDir it reads the instance's own skills (the engine's playbooks and each workspace's, each the file that wins); read-only
  activity        Labeled effort figures derived live from the activity event log (requires: project; optional milestone, task, idleGapMinutes, since, until) — read-only
  effort-month    A month's working days split per project in proportion to attended time (quiet waits removed), with named additions for unmeasured work, shipped and active milestones per project, every figure with its basis (requires: month YYYY-MM; optional holidays[], hoursPerDay, additions[]) — read-only; the operator adjusts before sending
  log-activity    Append one activity event from a protocol moment (requires: kind, project; optional milestone, task, ref, meta) — timestamp stamped by the command; store append is best-effort non-fatal
  timeline        Per-milestone decision timeline + three clocks (elapsed/active/attention), derived live (requires: project; optional milestone, task, idleGapMinutes, since, until) — read-only
  correct         Append a validated, append-only correction to a derived figure (requires: project, targetKind window|task, target, action discard|set, reason; optional value for set, milestone, task) — never edits the log
  setup           Inspect/advance the mandatory setup gate (action: status|stamp {act}|complete|skip {approved,reason}); an absent state file is grandfathered (complete); status also says in install whether the install is full or a trial

All args as JSON. Exit 0 = success (JSON on stdout), Exit 1 = error (JSON on stderr).`));
}

/** The list of commands without those whose part this engine does not hold; a line that is indented further goes with the command above it. */
function ownCommands(usage: string): string {
  let shown = true;
  return usage
    .split("\n")
    .filter((line) => {
      const command = /^ {2}([a-z][a-z-]*) /.exec(line)?.[1];
      if (command !== undefined) shown = leftOut(command) === undefined;
      else if (!line.startsWith("   ")) shown = true;
      return shown;
    })
    .join("\n");
}

/** A pipe takes writes asynchronously and process.exit drops what is still queued, so an answer over the 64 KB pipe buffer was cut; blocking writes finish before every exit of the entry. */
function blockPipedOutput(): void {
  for (const stream of [process.stdout, process.stderr]) {
    const handle = (stream as unknown as { _handle?: { setBlocking?: (blocking: boolean) => void } })._handle;
    handle?.setBlocking?.(true);
  }
}

function succeed(data: unknown): never {
  console.log(JSON.stringify(data, null, 2));
  process.exit(0);
}

/** What a person is told where this Node lacks the module some commands keep their data with; any other message as it is. */
function plainly(message: string): string {
  return message.includes("No such built-in module: node:sqlite") ? `This command needs Node 22.13 or later, and this is Node ${process.versions.node}.` : message;
}

function fail(message: string, details?: unknown): never {
  console.error(JSON.stringify({ error: plainly(message), details }, null, 2));
  process.exit(1);
}

/** Named one by one, since a root may name no engine and its folder is then an error to read. */
const briefPlaces = (config: typeof import("./config.js").config): import("./brief/bearing.js").BriefPlaces => ({ rootDir: config.rootDir, projectsDir: config.projectsDir, engineDir: engineDirForReading(config), instance: config.instance });

/**
 * Answer through a read-only command core, turning its refusal into the CLI's `fail`.
 *
 * The cores are shared with the eval runner's `cli-command` surface, so a row measures what the
 * operator's own command prints rather than a second implementation of it. See commands/read-only.ts.
 */
async function readOnly(name: string, data: unknown): Promise<unknown> {
  const { findPlacesOf } = await import("./brief/bearing.js");
  const { config } = await import("./config.js");
  const { runReadOnly } = await import("./commands/read-only.js");
  const { fixtureDirs } = await import("./workspaces/evals-dirs.js");
  try {
    return await runReadOnly(
      name,
      { ...(await findPlacesOf(briefPlaces(config))), evalsDirs: fixtureDirs(config.instance, engineDirForReading(config)) },
      (data ?? {}) as Record<string, unknown>,
    );
  } catch (error) {
    fail((error as Error).message);
  }
}

// ---------------------------------------------------------------------------
// Command handlers
// ---------------------------------------------------------------------------

/**
 * Refresh a design system's token snapshot from its stylesheet.
 *
 * The snapshot is generated, never hand-edited: a hand-maintained copy of the tokens drifts from the
 * stylesheet silently, which is the failure the design-system contract exists to prevent. The source
 * location is read from the design system's own metadata rather than hardcoded here, so publishing
 * the design system later moves the origin without changing this command.
 */
async function cmdRefreshTokens(data: any): Promise<void> {
  const { designSystem, dryRun } = data;
  if (!designSystem) fail("Missing required: designSystem");

  const { readFile, writeFile } = await import("node:fs/promises");
  const { join, resolve } = await import("node:path");
  const { fileExists } = await import("./utils/files.js");
  const { config } = await import("./config.js");
  const { buildSnapshot, detectSnapshotDrift } = await import("./design/tokens.js");
  const { parse } = await import("yaml");

  const { locateDesignSystem } = await import("./design/locate.js");

  const { dir: systemDir, searched } = locateDesignSystem(config, designSystem);
  if (!systemDir) fail(`Design system "${designSystem}" was not found in ${searched.join(", ")}`, { searched });
  const metadataPath = join(systemDir, "design-system.yaml");
  if (!(await fileExists(metadataPath))) {
    fail(`Design system "${designSystem}" has no design-system.yaml`, { expected: metadataPath });
  }

  const metadata = parse(await readFile(metadataPath, "utf8")) ?? {};
  const relativeSource: string | undefined = metadata.tokenSource;
  if (!relativeSource) {
    fail(`design-system.yaml declares no tokenSource, so there is nothing to read`, { metadataPath });
  }

  const sourcePath = resolve(config.rootDir, relativeSource);
  if (!(await fileExists(sourcePath))) {
    fail(`Token source not found`, { declared: relativeSource, resolved: sourcePath });
  }

  const css = await readFile(sourcePath, "utf8");
  const snapshotPath = join(systemDir, "tokens.json");

  if (await fileExists(snapshotPath)) {
    const existing = JSON.parse(await readFile(snapshotPath, "utf8"));
    const drift = detectSnapshotDrift(existing, css);
    if (!drift.drifted && !dryRun) {
      succeed({ designSystem, snapshot: snapshotPath, refreshed: false, reason: "already current" });
    }
  }

  const snapshot = buildSnapshot(css, {
    path: relativeSource,
    takenOn: new Date().toISOString().slice(0, 10),
    designSystemName: designSystem,
    designSystemVersion: metadata.version,
  });

  if (!dryRun) {
    assertNotInEngine(config.instance, engineDirForReading(config), snapshotPath, "refreshing a design system's tokens");
    writePlain(snapshotPath, JSON.stringify(snapshot, null, 2) + "\n");
  }

  succeed({
    designSystem,
    snapshot: snapshotPath,
    refreshed: !dryRun,
    tokenCount: snapshot.tokens.length,
    sourceHash: snapshot.source.hash,
  });
}

/**
 * Rebuild the knowledge-graph index from the repo's own files.
 *
 * The same shape as `refresh-tokens`, for the same reason: the index is a projection, and a
 * projection has to be rebuildable by command rather than by hand or it becomes a second source of
 * truth that nobody remembers to update. Nothing drifted means nothing is written.
 *
 * The skipped list is summarised rather than dumped — a large tree can skip many small things, and a
 * count with a sample is what an operator reads. Nothing is hidden: the count is the whole count.
 */
async function cmdRefreshGraph(data: any): Promise<void> {
  const { dryRun, force } = data ?? {};

  const { config } = await import("./config.js");
  const { refreshGraph } = await import("./graph/refresh.js");
  const { workspaceContext } = await import("./workspaces/commands.js");
  const { layersOf } = await import("./workspaces/layers.js");

  const report = await refreshGraph({
    rootDir: config.rootDir,
    domain: config.domain,
    dryRun: Boolean(dryRun),
    force: Boolean(force),
    ...workspaceContext(config.instance),
    conventions: layersOf(config.instance, engineDirForReading(config), "conventions"),
  }).catch((error) => {
    if (error instanceof Error && error.name === "ProjectConflictError") fail(error.message);
    throw error;
  });

  const skipped = report.skipped ?? [];
  succeed({
    index: report.index,
    refreshed: report.refreshed,
    ...(report.reason ? { reason: report.reason } : {}),
    sources: report.sources,
    drift: report.drift.drifted
      ? {
          reason: report.drift.reason,
          changed: report.drift.changed,
          added: report.drift.added,
          removed: report.drift.removed,
        }
      : false,
    ...(report.counts ? { counts: report.counts } : {}),
    skipped: skipped.length,
    ...(skipped.length > 0 ? { skippedSample: skipped.slice(0, 10) } : {}),
  });
}

/**
 * Answer a question from the knowledge-graph index.
 *
 * Text rather than JSON, through the same renderer the injection hook uses. The output has two
 * readers — the operator at a terminal and a model reading injected context — and a second renderer
 * for the second reader is how the two would come to disagree about what a fact looks like.
 *
 * A missing index is an error rather than an empty answer: at the command line that is a mistake
 * worth naming, with the command that fixes it. The hook makes the opposite choice for the same
 * situation, deliberately, because it must never interrupt anything.
 *
 * The seeds line arrives bounded because the renderer bounds it, not because this command asks. That
 * is the point: the agent obligation to run this over Bash made the command the path an ambiguous
 * question is expensive on, and a bound the caller has to opt into is a bound the next caller misses.
 */
async function cmdQueryGraph(data: any): Promise<void> {
  const { question, hops, topK, asOf } = data ?? {};
  if (typeof question !== "string" || question.trim().length === 0) {
    fail("Missing required: question");
  }

  const { join } = await import("node:path");
  const { config } = await import("./config.js");
  const { fileExists } = await import("./utils/files.js");
  const { GRAPH_DB_PATH, openGraphDb } = await import("./graph/store.js");
  const { queryGraph, renderFacts } = await import("./graph/query.js");

  const indexPath = join(config.rootDir, GRAPH_DB_PATH);
  if (!(await fileExists(indexPath))) {
    fail(`No knowledge-graph index at ${indexPath}`, {
      fix: "node mcp-server/dist/cli.js refresh-graph",
    });
  }

  const db = openGraphDb(indexPath);
  try {
    const answer = queryGraph(db, question, {
      ...(hops === undefined ? {} : { hops: Number(hops) }),
      ...(topK === undefined ? {} : { topK: Number(topK) }),
      ...(asOf === undefined ? {} : { asOf: String(asOf) }),
    });
    console.log(renderFacts(answer));

    // After the answer, never before: what was asked is worth keeping, but losing it is not worth
    // failing the answer over — the store's writer swallows its own failures. The eval surfaces
    // reach the library directly and never pass through here, which is what keeps sweeps out of
    // the store.
    const { QUESTIONS_PATH, appendQuestion } = await import("./activity/questions.js");
    await appendQuestion(join(config.rootDir, QUESTIONS_PATH), {
      ts: new Date().toISOString(),
      question,
      source: "query-graph",
      matched: answer.facts.length,
      total: answer.total,
    });
  } finally {
    db.close();
  }
}

/**
 * Run the eval corpus against the surfaces it names.
 *
 * The corpus is repo-owned (`domains/it/evals/rows`), so the command takes no path — pointing it at
 * some other directory would let a run report on rows nobody else can see. A row set that fails to
 * load is reported alongside the run rather than swallowed: a corpus that half-loaded and looks green
 * is the failure mode this whole milestone exists to prevent.
 */
async function cmdEvalRun(data: any): Promise<void> {
  const { record, invalidRows } = await runEvalCorpus(data);
  succeed({ ...record, invalidRows });
}

/**
 * Load the corpus and run it — shared by the run, the baseline and the delta, so all three measure the
 * same thing the same way. A baseline recorded by a different path than the candidate is compared by
 * would make every delta suspect.
 */
async function runEvalCorpus(data: any): Promise<{ record: any; invalidRows: string[] }> {
  const { join } = await import("node:path");
  const { config } = await import("./config.js");
  const { loadLayeredRows } = await import("./evals/rows.js");
  const { EVALS_HOME } = await import("./workspaces/evals-dirs.js");
  const { defaultSurfaces, runEvals } = await import("./evals/run.js");
  const { todayDate } = await import("./utils/history.js");

  const engineDir = engineDirForReading(config);
  const { rows, errors, searched, evalsDirsOf } = await loadLayeredRows(config.instance, engineDir);
  if (rows.length === 0) {
    fail(`No eval rows at ${searched.join(", ")}`, {
      invalidRows: errors,
      authoring: join(engineDir, EVALS_HOME, "README.md"),
    });
  }

  const wanted: unknown = data?.rows;
  let selected = rows;
  if (Array.isArray(wanted) && wanted.length > 0) {
    const ids = wanted.map(String);
    const missing = ids.filter((id) => !rows.some((row) => row.id === id));
    if (missing.length > 0) fail(`No such row(s): ${missing.join(", ")}`, { known: rows.map((row) => row.id) });
    selected = rows.filter((row) => ids.includes(row.id));
  }

  const record = await runEvals(
    selected,
    defaultSurfaces({ rootDir: config.rootDir, projectsDir: config.projectsDir, version: packageVersion(), ...workspaceContext(config.instance) }),
    { date: data?.date ?? todayDate(), evalsDirsOf },
  );
  return { record, invalidRows: errors };
}

/**
 * Record a run as the baseline, or list the history.
 *
 * Recording while a baseline stands demands the id being replaced and a reason, because replacing a
 * baseline is how a measured regression stops being visible. Nothing is deleted either way: the
 * replaced baseline keeps its measurement and gains the ledger's superseded annotation.
 */
async function cmdEvalBaseline(data: any): Promise<void> {
  const { config } = await import("./config.js");
  const { baselinesHome, listBaselines, recordBaseline } = await import("./evals/baseline.js");

  const home = baselinesHome(config.rootDir);
  if (data?.list) {
    const records = await listBaselines(home);
    succeed({
      home,
      baselines: records.map((record) => ({
        id: record.id,
        date: record.date,
        outcome: record.outcome ?? "completed",
        ...(record.supersededBy ? { supersededBy: record.supersededBy, supersededReason: record.supersededReason } : {}),
        totals: record.run.totals,
      })),
    });
  }

  const { record, invalidRows } = await runEvalCorpus(data);
  try {
    const result = await recordBaseline(home, record, {
      ...(data?.id ? { id: String(data.id) } : {}),
      ...(data?.supersedes ? { supersedes: String(data.supersedes) } : {}),
      ...(data?.reason ? { reason: String(data.reason) } : {}),
    });
    succeed({
      baseline: result.baseline.id,
      path: result.path,
      ...(result.superseded
        ? { superseded: { id: result.superseded.id, reason: result.superseded.supersededReason } }
        : {}),
      totals: record.totals,
      cost: record.cost,
      invalidRows,
    });
  } catch (error) {
    fail((error as Error).message);
  }
}

/**
 * Run a candidate and difference it against the standing baseline. Read-only: a delta never records
 * anything, so looking at a regression and recording over it stay two separate decisions.
 */
async function cmdEvalDelta(data: any): Promise<void> {
  const { config } = await import("./config.js");
  const { baselinesHome, diffRuns, liveBaselines, readBaseline } = await import("./evals/baseline.js");

  const home = baselinesHome(config.rootDir);
  let baseline;
  if (data?.baseline) {
    try {
      baseline = await readBaseline(home, String(data.baseline));
    } catch {
      fail(`No baseline "${data.baseline}" at ${home}`);
    }
  } else {
    const live = await liveBaselines(home);
    if (live.length === 0) {
      fail(`No baseline recorded at ${home}`, { fix: "node mcp-server/dist/cli.js eval-baseline '{}'" });
    }
    baseline = live[live.length - 1];
  }

  const { record, invalidRows } = await runEvalCorpus(data);
  // The rows the candidate ran, recorded alongside the differences. The delta itself keys on
  // evaluators that moved, and a row that stayed green appears nowhere in it — so a delta over a
  // perfectly stable corpus would look, to the tier gate, exactly like a delta that skipped every
  // row. This is what the gate reads to answer whether a citation covered the skill it claims to.
  succeed({ ...diffRuns(baseline, record), rowsRun: record.rows.map((result: { rowId: string }) => result.rowId), invalidRows });
}

/**
 * The routing digest: what routed runs cost, where escalations concentrate, and what neither figure
 * measures. Read-only over the activity log, derived at read time like every other effort figure.
 */
async function cmdRoutingReport(data: any): Promise<void> {
  const { join } = await import("node:path");
  const { config } = await import("./config.js");
  const { ACTIVITY_EVENTS_PATH, readActivityEvents } = await import("./activity/store.js");
  const { routingReport } = await import("./evals/routing.js");

  const logPath = join(config.rootDir, ACTIVITY_EVENTS_PATH);
  const { events, skipped } = await readActivityEvents(logPath);
  const scoped = data?.project ? events.filter((event) => event.project === String(data.project)) : events;

  succeed({
    log: logPath,
    ...(data?.project ? { project: String(data.project) } : {}),
    ...routingReport(scoped, {
      ...(data?.since ? { since: String(data.since) } : {}),
      ...(data?.until ? { until: String(data.until) } : {}),
      malformedSkipped: skipped,
    }),
  });
}

/**
 * Change a skill's declared model tier — only with a green eval delta that covered the skill's rows.
 *
 * Operator-confirmed like promote and retire, because it is a claim about quality as much as a config
 * edit. Every refusal names its own gap: no citation, a regression in the cited run, rows tagged to
 * the skill the run never touched, a judgement skill being moved off frontier. The write is a
 * line-level frontmatter edit and the change appends its citation to the activity log, so the ledger
 * of tier moves is derivable from the same log the savings report reads.
 */
async function cmdSetModelTier(data: any): Promise<void> {
  const { skill, tier, delta, approved } = data ?? {};
  if (!skill || !tier || !delta || approved !== true) {
    fail("Missing required: skill, tier, delta (path to an eval-delta run), approved:true");
  }

  const { join, dirname, basename } = await import("node:path");
  const { readFile, writeFile } = await import("node:fs/promises");
  const { config } = await import("./config.js");
  const { MODEL_TIERS, syncInstanceSkillsMap, syncSkillsMap } = await import("./self-improving/skills-map.js");
  const { copyEngineSkill } = await import("./self-improving/skill-copy.js");
  const { resolveNamedItems } = await import("./workspaces/layers.js");
  const { loadLayeredRows, rowsForSkill } = await import("./evals/rows.js");
  const { TIER_CHANGE_KIND, gateTierChange, tierChangeTarget } = await import("./evals/routing.js");
  const { setFrontmatterField } = await import("./utils/frontmatter.js");

  if (!(MODEL_TIERS as readonly string[]).includes(String(tier))) {
    fail(`tier "${tier}" is not one of ${MODEL_TIERS.join(", ")}`);
  }

  const { file: target, workspace } = tierChangeTarget(config.instance, config.engineDir, String(skill));
  let source: string;
  try {
    source = await readFile(target, "utf-8");
  } catch {
    fail(`No playbook for skill "${skill}" at ${target}`);
  }

  // The skills map is the authoritative index of what a skill declares, so the classification the
  // gate reads is the same one every other reader sees — not a second parse of the same frontmatter.
  const { entries } = await instanceSkills(config);
  const entry = entries.find((candidate) => candidate.name === String(skill));

  const citation = resolveAgainstRoot(config.rootDir, join, String(delta));
  let cited = null;
  try {
    cited = JSON.parse(await readFile(citation, "utf-8"));
  } catch {
    cited = null;
  }

  const { rows } = await loadLayeredRows(config.instance, engineDirForReading(config));
  const taggedRows = rowsForSkill(rows, String(skill)).map((row) => row.id);

  const verdict = gateTierChange({
    skill: String(skill),
    to: tier,
    citation,
    delta: cited,
    taggedRows,
    classification: entry?.classification ?? "unclassified",
  });

  if (!verdict.allowed) {
    fail(`Tier change refused for "${skill}"`, { refusals: verdict.refusals, citation, taggedRows });
  }

  const edited = setFrontmatterField(source, "model-tier", String(tier));
  if (edited.previous === String(tier)) {
    succeed({ skill, tier, unchanged: true, note: `"${skill}" already declares ${tier}; nothing written`, citation });
  }

  // With workspaces an engine skill is changed through the workspace copy, so the engine is only read.
  let playbook = target;
  if (config.instance.mode === "instance") {
    if (workspace === undefined) {
      try {
        playbook = (await copyEngineSkill(config.instance, config.engineDir, String(skill), { scope: data.project ? { project: String(data.project) } : {} })).file;
      } catch (error) {
        fail((error as Error).message);
      }
    }
    writePlain(playbook, setFrontmatterField(await readFile(playbook, "utf-8"), "model-tier", String(tier)).text);
    await syncInstanceSkillsMap(config.rootDir, resolveNamedItems(config.instance, config.engineDir, "skills"));
  } else {
    writePlain(target, edited.text);
    await syncSkillsMap(dirname(dirname(target)));
  }

  const { emitActivity } = await import("./commands/core.js");
  await emitActivity(TIER_CHANGE_KIND, {
    project: data.project ? String(data.project) : basename(config.rootDir),
    meta: {
      skill: String(skill),
      from: edited.previous ?? "frontier (undeclared)",
      to: String(tier),
      citation,
      coveredRows: verdict.covered,
      baseline: cited?.baselineId ?? null,
    },
  });

  succeed({
    skill,
    from: edited.previous ?? "frontier (undeclared)",
    to: tier,
    playbook,
    citation,
    coveredRows: verdict.covered,
    logged: TIER_CHANGE_KIND,
  });
}

/**
 * Mine the activity log's drift events into draft eval rows.
 *
 * Read-only in both directions: the log is read and never written, and the drafts are printed for the
 * operator rather than added to the corpus. Recent rejections and the repeat-rejection blacklist come
 * from the same funnel telemetry `propose` reads, so a draft the operator has already declined comes
 * back marked as declined instead of arriving fresh every week.
 */
async function cmdEvalMine(data: any): Promise<void> {
  const { join, relative } = await import("node:path");
  const { config } = await import("./config.js");
  const { fileExists } = await import("./utils/files.js");
  const { ACTIVITY_EVENTS_PATH, readActivityEvents } = await import("./activity/store.js");
  const { mineDriftRows } = await import("./evals/mine.js");

  const logPath = join(config.rootDir, ACTIVITY_EVENTS_PATH);
  const { events, skipped } = await readActivityEvents(logPath);

  let rejectedKeys;
  let blacklistKeys;
  const { TELEMETRY_DB_PATH, openTelemetryDb } = await import("./self-improving/telemetry.js");
  const { rejectedDedupKeys } = await import("./self-improving/funnel.js");
  const { blacklistedKeys } = await import("./self-improving/blacklist.js");
  const dbPath = resolveAgainstRoot(config.rootDir, join, data?.telemetryDb ?? TELEMETRY_DB_PATH);
  if (await fileExists(dbPath)) {
    const db = openTelemetryDb(dbPath);
    try {
      rejectedKeys = rejectedDedupKeys(db);
      blacklistKeys = blacklistedKeys(db, data?.blacklistThreshold);
    } finally {
      db.close();
    }
  }

  // The skills map, read here rather than in the miner: the miner has no filesystem call of any kind,
  // which is what makes "a draft cannot write itself into the corpus" a property rather than a promise.
  // Without it every draft would come back untagged, and an adopted untagged row is coverage the tier
  // gate cannot count.
  const { entries: skills } = await instanceSkills(config);

  const result = mineDriftRows(events, { rejectedKeys, blacklistedKeys: blacklistKeys, skills });
  const target = layerWriteTarget(config.instance, "eval-rows");
  succeed({
    log: logPath,
    ...(skipped > 0 ? { unreadableLines: skipped } : {}),
    ...result,
    adoption:
      target.workspace === undefined
        ? "drafts are proposals: nothing joins domains/it/evals/rows until you write it there"
        : `drafts are proposals: nothing joins the corpus until you write it into ${relative(config.rootDir, target.path)}, the rows folder of workspace "${target.workspace}"`,
  });
}

async function cmdCreateSpec(data: any): Promise<void> {
  const { validateSpec } = await import("./validation/schemas.js");
  const { renderSpec } = await import("./templates/spec.js");
  const { projectPath, fileExists, writeMarkdown, ensureDir } = await import("./utils/files.js");
  const { dirname } = await import("node:path");

  const { project, name, ...specFields } = data;
  if (!project || !name) fail("Missing required: project, name");

  const projectMdPath = projectPath(project, "project.md");
  if (!(await fileExists(projectMdPath))) fail(`Project "${project}" not found`);

  // A new spec must state its success criteria; existing specs are never re-validated here.
  const validation = validateSpec(specFields, { requireDoneCriteria: true });
  if (!validation.valid) fail("Spec validation failed", validation.errors);

  const specPath = projectPath(project, "specs", `${name}.md`);
  if (await fileExists(specPath)) fail(`Spec "${name}" already exists`);

  const markdown = renderSpec({ name, ...specFields });
  await ensureDir(dirname(specPath));
  await writeMarkdown(specPath, markdown);

  succeed({
    path: specPath,
    requirements: specFields.requirements?.length ?? 0,
    successCriteria: specFields.successCriteria?.length ?? 0,
  });
}

async function cmdCreatePlan(data: any): Promise<void> {
  const { validatePlan } = await import("./validation/schemas.js");
  const { renderPlan } = await import("./templates/plan.js");
  const { checkForLegacyPlans } = await import("./validation/legacy-gate.js");
  const { projectPath, fileExists, writeMarkdown, readMarkdown, ensureDir, resolveSpecRef } = await import("./utils/files.js");
  const { contentHash } = await import("./utils/hash.js");
  const { extractFrIds } = await import("./validation/invariants.js");
  const { traceDoneWhen } = await import("./validation/done-criteria.js");
  const { dirname } = await import("node:path");

  const { project, name, specRef, overview, dependencies, phases, posture, postureReason, contracts, invariants, uiWork, textWork, designSystem, doneWhen } =
    data;
  if (!project || !name || !specRef || !overview || !phases) {
    fail("Missing required: project, name, specRef, overview, phases");
  }

  const projectMdPath = projectPath(project, "project.md");
  if (!(await fileExists(projectMdPath))) fail(`Project "${project}" not found`);

  // Normalize specRef before resolving: tolerate a leading 'specs/' segment and a
  // missing '.md', so 'v1-scope.md', 'v1-scope', and 'specs/v1-scope.md' all
  // resolve to the same spec under specs/. The stored/displayed form is left
  // unchanged below (always 'specs/{name}.md'), so existing plans keep validating.
  const { normalized: normalizedSpecRef, path: specPath } = resolveSpecRef(project, specRef);
  if (!(await fileExists(specPath))) fail(`Spec "${specRef}" not found (resolved to ${specPath})`);

  // Stamp a snapshot of the spec so validate can later flag drift (FRs added/
  // removed, or content changed) since this plan was authored.
  const specContent = await readMarkdown(specPath);
  const specSnapshot = { hash: contentHash(specContent), frIds: extractFrIds(specContent) };

  const plansDir = projectPath(project, "plans");
  const legacyCheck = await checkForLegacyPlans(plansDir);
  if (legacyCheck.hasLegacy) fail("Legacy XML plans detected", legacyCheck.legacyFiles);

  // Normalize phases for validation
  const phasesNorm = phases.map((p: any) => ({
    name: p.name,
    tasks: p.tasks.map((t: any) => ({
      ...t,
      parallel: t.parallel ?? false,
      blockedBy: t.blockedBy ?? [],
    })),
  }));

  const validation = validatePlan(
    { phases: phasesNorm, posture, postureReason, contracts, invariants, uiWork, textWork, designSystem, doneWhen },
    { requireDoneCriteria: true },
  );
  if (!validation.valid) fail("Plan validation failed", validation.errors);

  // Done When must trace to the spec's success criteria (a legacy spec without them imposes nothing).
  const traceErrors = traceDoneWhen(specContent, normalizedSpecRef, doneWhen);
  if (traceErrors.length > 0) fail("Plan Done When does not trace to the spec", traceErrors);

  const { doneWhenUnseen } = await import("./validation/plan-review.js");
  const unseen = (doneWhen ?? []).flatMap((entry: import("./templates/plan.js").DoneWhenEntry, index: number) => {
    const problem = doneWhenUnseen(entry);
    return problem === null ? [] : [`doneWhen.${index} "${entry.outcome}": ${problem}`];
  });
  if (unseen.length > 0) fail("Plan Done When does not say how each outcome is seen", unseen);

  // Verify-quality gate: every task verify must be a command that can fail.
  const { assessProof, assessInvariants } = await import("./validation/verify-quality.js");
  const proseVerifies: string[] = [];
  for (const phase of phasesNorm) {
    for (const task of phase.tasks) {
      const assessment = assessProof(String(task.verify ?? ""));
      if (!assessment.runnable) {
        proseVerifies.push(`${task.task}: ${assessment.reason}`);
      }
    }
  }
  if (proseVerifies.length > 0) {
    fail(
      "Plan has tasks whose verify cannot fail: each is refused with the reason and how to write it so that it can.",
      proseVerifies,
    );
  }

  // Same gate for plan invariants: a must-not-break check has to be runnable.
  const proseInvariants = assessInvariants((invariants ?? []).map(String));
  if (proseInvariants.length > 0) {
    fail(
      "Plan has invariants that cannot fail. Each invariant must be a command whose failure reaches its exit code and that asserts a property that already holds.",
      proseInvariants,
    );
  }

  const planPhases = phases.map((p: any, i: number) => ({
    name: p.name,
    number: i + 1,
    tasks: p.tasks.map((t: any) => ({
      ...t,
      parallel: t.parallel ?? false,
      blockedBy: t.blockedBy ?? [],
    })),
  }));

  const today = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const planPath = projectPath(project, "plans", `${today}-${name}.md`);
  if (await fileExists(planPath)) fail(`Plan "${name}" already exists for today`);

  const markdown = renderPlan({
    name,
    overview,
    doneWhen,
    specRef: `specs/${normalizedSpecRef}.md`,
    specSnapshot,
    dependencies: dependencies ?? [],
    contracts,
    invariants,
    phases: planPhases,
    posture,
    postureReason,
    // The declarations of UI and text work and a design-system override are plan-level fields like posture:
    // the reviewer reads them back from the rendered lines, so they have to be written here.
    uiWork,
    textWork,
    designSystem,
  });

  await ensureDir(dirname(planPath));
  await writeMarkdown(planPath, markdown);

  const totalTasks = planPhases.reduce((sum: number, p: any) => sum + p.tasks.length, 0);
  const postureAsk = postureAskFor(posture, postureReason);
  succeed({ path: planPath, phases: planPhases.length, totalTasks, ...(postureAsk === null ? {} : { postureAsk }) });
}

/** What create-plan says when a plan was made without its posture or without the reason for it. */
function postureAskFor(posture: string | undefined, postureReason: string | undefined): string | null {
  const levels = "the levels are described in domains/it/control-posture.md and docs/guides/standard-vs-driver.md";
  if (posture === undefined) {
    return `No posture is given: propose one in posture with the reason for it in postureReason before the plan goes to the operator, who decides; ${levels}.`;
  }
  if (postureReason === undefined) {
    return `The posture ${posture} is given with no reason: propose the reason in postureReason before the plan goes to the operator, who decides; ${levels}.`;
  }
  return null;
}

// Thin wrapper: the CLI turns a core result into a succeed() exit and a
// CommandError into a fail() exit. The web endpoints call the same cores.
async function runCore(core: (data: any) => Promise<any>, data: any): Promise<void> {
  try {
    succeed(await core(data));
  } catch (error) {
    if (error instanceof CommandError) fail(error.message, error.details);
    throw error;
  }
}

async function cmdClaimTask(data: any): Promise<void> {
  await runCore((input) => claimTaskCore(input, handedIn(hasPart).core), data);
}

/** The checks of a close, with the runners' own output on stderr so that stdout stays the answer. */
async function closeChecks(): Promise<CloseChecks> {
  const { closeChecksFor } = await import("./tasks/close-checks.js");
  const { context, heavy } = await checkSetup();
  return closeChecksFor(context, heavy, (text) => void process.stderr.write(text));
}

/** Where the checks of a close work and the line their heavy jobs go through. */
async function checkSetup() {
  const { config } = await import("./config.js");
  const { findProject } = await import("./workspaces/resolve.js");
  const context = {
    rootDir: config.rootDir,
    codebasesDir: config.codebasesDir,
    projectDir: (project: string) => findProject(config.instance, project)?.dir ?? null,
    cliPath: fileURLToPath(import.meta.url),
  };
  const { workspaceFinder } = await import("./heavy/workspace.js");
  const heavy = { registryDir: config.heavyJobsDir, headroomMb: config.heavyHeadroomMb, estimates: config.heavyJobEstimates, workspaceOf: workspaceFinder(config.instance, context) };
  return { context, heavy };
}

async function cmdUpdateStatus(data: any): Promise<void> {
  await runCore(async (input) => updateStatusCore(input, { checks: await closeChecks() }), data);
}

// Version single-sourced from package.json (see the single-source-config-value
// convention). Read here in the CLI entry (import.meta is fine — cli.ts is never
// bundled into the ts-jest transform) and injected into completeCore, which stays
// import.meta-free so it unit-tests cleanly.
function packageVersion(): string {
  try {
    const pkgUrl = new URL("../package.json", import.meta.url);
    return (JSON.parse(readFileSync(pkgUrl, "utf-8")) as { version: string }).version;
  } catch {
    return "";
  }
}

async function cmdComplete(data: any): Promise<void> {
  const { homedir } = await import("node:os");
  const { claudeTranscriptRoot } = await import("./utils/claude-transcripts.js");
  // The host's records, which a close given a reader compares it against.
  const transcriptRoot = claudeTranscriptRoot(homedir());
  await runCore(async (input) => completeCore(input, { ...handedIn(hasPart).core, checks: await closeChecks(), transcriptRoot }), { currentVersion: packageVersion(), ...data });
}

async function cmdFoundLater(data: unknown): Promise<void> {
  const input = onlyFields(data, "found-later", ["project", "milestone", "taskId", "work", "by", "missed"]);
  const { FoundLaterRefusal, foundLaterFigures, readFoundLaterInput, recordFoundLater } = await import("./metrics/found-later.js");
  const { fileExists, projectPath } = await import("./utils/files.js");
  const { todayDate } = await import("./utils/history.js");
  try {
    const asked = readFoundLaterInput(input);
    const record = { ...asked, milestone: resolveMilestoneName(asked.milestone) };
    if (!(await fileExists(projectPath(record.project, "project.md")))) fail(`Unknown project "${record.project}"`);
    const stateDir = projectPath(record.project, "state");
    const recorded = await recordFoundLater(stateDir, record, todayDate());
    succeed({ ...(recorded === null ? { recorded: false, reason: "the same record is there already" } : { recorded }), figures: await foundLaterFigures(stateDir, record.milestone) });
  } catch (error) {
    if (error instanceof FoundLaterRefusal) fail(error.message);
    throw error;
  }
}

async function cmdLooks(data: unknown): Promise<void> {
  const input = onlyFields(data, "looks", ["project", "startLines", "limit"]);
  if (input.project !== undefined && typeof input.project !== "string") fail("Invalid looks input: project must be a string");
  const { waitingLines, waitingPlans } = await import("./tasks/waiting.js");
  const plans = await waitingPlans(input.project as string | undefined);
  const { config } = await import("./config.js");
  const pages = (await handedIn(hasPart).waitingPages?.(config.rootDir, input.project as string | undefined)) ?? [];
  if (input.startLines !== true) succeed({ waiting: plans, ...(pages.length === 0 ? {} : { pages }) });
  const limit = typeof input.limit === "number" && input.limit > 0 ? input.limit : 1500;
  const text = waitingLines(plans, limit, pages);
  return finishWith(0, "stdout", text === "" ? "" : `${text}\n`);
}

async function cmdHistoryMove(data: unknown): Promise<void> {
  const { project, file, take } = onlyFields(data, "history-move", ["project", "file", "take"]);
  if (typeof project !== "string" || typeof file !== "string") fail("Missing required: project, file");
  if (take !== undefined && (!Array.isArray(take) || take.some((one) => typeof one !== "string"))) fail("Invalid history-move input: take must be a list of headings, item lines or ids");
  const { projectPath, fileExists } = await import("./utils/files.js");
  const { config } = await import("./config.js");
  const projectDir = projectPath(project as string);
  if (!(await fileExists(projectDir))) fail(`Unknown project: ${project}`);
  const { historyMove } = await import("./room/history.js");
  try {
    succeed(await historyMove({ rootDir: config.rootDir, projectDir, project: project as string, file: file as string, ...(take === undefined ? {} : { take: take as string[] }) }));
  } catch (error) {
    fail((error as Error).message);
  }
}

async function cmdRoomStart(data: unknown): Promise<void> {
  const { cwd, limit } = onlyFields(data, "room-start", ["cwd", "limit"]);
  const { startLines } = await import("./room/start.js");
  const { config } = await import("./config.js");
  const text = startLines(config.rootDir, { ...(typeof cwd === "string" ? { cwd } : {}), ...(typeof limit === "number" ? { limit } : {}) });
  return finishWith(0, "stdout", text === "" ? "" : `${text}\n`);
}

async function cmdCheckpoint(data: any): Promise<void> {
  const { checkpointCore } = await import("./notes/checkpoint.js");
  await runCore(checkpointCore, data);
}

async function cmdResume(data: any): Promise<void> {
  const { resumeCore } = await import("./notes/resume.js");
  await runCore(resumeCore, data);
}

async function cmdSyncHistory(data: any): Promise<void> {
  const { project } = data;
  if (!project) fail("Missing required: project");
  const confirm: string[] = Array.isArray(data.confirm) ? data.confirm.map(String) : [];

  const { projectPath, fileExists } = await import("./utils/files.js");
  const { reconcileHistory } = await import("./utils/history.js");

  if (!(await fileExists(projectPath(project, "project.md")))) fail(`Project "${project}" not found`);

  const result = await reconcileHistory(project, confirm);
  succeed(result);
}

/**
 * Mark a ledgered milestone reverted.
 *
 * Operator-confirmed in the shape `promote` and `retire` use, because it edits the
 * project's record of what happened rather than its working state. The reason is
 * required for the same purpose the superseded status requires one: a bare revert
 * records that something was undone while losing the only part a later reader needs.
 * The date defaults to today but is accepted, so a revert recorded after the fact
 * carries the date it happened rather than the date it was typed.
 */
async function cmdRevertMilestone(data: any): Promise<void> {
  const { project, reason, approved } = data;
  if (!project || !data.milestone || typeof reason !== "string" || reason.trim() === "" || approved !== true) {
    fail("Missing required: project, milestone, reason, approved:true (operator confirmation)");
  }

  const { projectPath, fileExists } = await import("./utils/files.js");
  const { revertMilestone, todayDate } = await import("./utils/history.js");
  const { resolveMilestoneName } = await import("./commands/core.js");

  if (!(await fileExists(projectPath(project, "project.md")))) fail(`Project "${project}" not found`);

  const date = typeof data.date === "string" && data.date !== "" ? data.date : todayDate();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail(`Invalid date "${date}": expected YYYY-MM-DD`);

  const milestone = resolveMilestoneName(data.milestone);
  const entry = await revertMilestone(project, milestone, { reason, date });
  if (!entry) {
    fail(
      `Milestone "${milestone}" is not in state/history.yaml, so there is no record to revert. ` +
        `A revert annotates work that was recorded as closed — close it with complete, or record it ` +
        `with sync-history, and then revert it.`,
    );
  }

  succeed({ project, milestone, revertedOn: entry.revertedOn, revertedReason: entry.revertedReason });
}

async function cmdInit(data: any): Promise<void> {
  // The logic is in commands/core.ts (initCore) so the tests and the companion share it. `workspace`
  // names the workspace to create in; omitted, the instance default (legacy mode: today's folder).
  await runCore(initCore, data);
}

async function cmdMilestones(data: any): Promise<void> {
  const { project } = data;
  // all:true lists every project's milestones across the mounted workspaces (the read-only core).
  if (data.all === true) succeed(await readOnly("milestones", data));
  if (!project) fail("Missing required: project");

  const { projectPath, fileExists, isWorkspaceMode, projectWorkspace } = await import("./utils/files.js");
  if (!(await fileExists(projectPath(project, "project.md")))) fail(`Project "${project}" not found`);

  // Read-only classification — reports active / completed / planned-not-started.
  // It performs no writes and never auto-activates a milestone.
  const { listMilestones } = await import("./tools/list-milestones.js");
  const milestones = await listMilestones(project);
  const workspace = isWorkspaceMode() ? projectWorkspace(project)?.workspace : undefined;
  succeed({ project, ...(workspace === undefined ? {} : { workspace }), ...milestones });
}

async function cmdNextTasks(data: any): Promise<void> {
  const { project, milestone } = data;
  if (!project) fail("Missing required: project");
  if (!milestone) fail("Missing required: milestone");

  const { getNextTasks, asNextTasksError } = await import("./tools/get-next-tasks.js");
  try {
    succeed(await getNextTasks(project, milestone));
  } catch (error) {
    const refusal = asNextTasksError(error);
    fail(refusal.message, { code: refusal.code, suggestion: refusal.suggestion, context: refusal.context });
  }
}

async function cmdSyncConv(data: any): Promise<void> {
  const { project } = data;
  if (!project) fail("Missing required: project");

  // Capturing session or project state for resume is /wrap-up, not this command.
  const { gatherConventionData, asConventionError } = await import("./tools/sync-conventions.js");
  try {
    succeed(await gatherConventionData(project));
  } catch (error) {
    const refusal = asConventionError(error);
    fail(refusal.message, { code: refusal.code, suggestion: refusal.suggestion, context: refusal.context });
  }
}

async function cmdValidate(data: any): Promise<void> {
  const { project, includeArchived, copy } = data;
  if (!project) fail("Missing required: project");

  const { projectPath, projectWorkspace, isWorkspaceMode, fileExists } = await import("./utils/files.js");
  const { runDetect } = await import("./validation/invariants.js");
  const { detectReport } = await import("./commands/read-only.js");

  const projectMdPath = projectPath(project, "project.md");
  if (!(await fileExists(projectMdPath))) fail(`Project "${project}" not found`);

  // Detect mode is read-only: load artifacts, run invariants, report. No writes.
  // Findings on archived plans are withheld from `violations` but returned in
  // `exempted` and counted, so a shrinking count never reads as work done.
  // `includeArchived` withholds nothing, reproducing the pre-exemption output.
  const result = await runDetect(project, { copy });
  // The write, and the only one — kept here rather than beside the detection so
  // that "validate records telemetry" is a property of the command a reader can
  // see, and so the read-only core the eval allowlist calls can be the same
  // detection with this line simply absent.
  // Telemetry records only what is actionable. Withheld history would otherwise
  // re-accrue an event on every run and skew the loop-metrics topViolations
  // ranking — the same distortion the move to distinct-target counting fixed.
  // This is deliberately outside the includeArchived branch: that flag is an
  // inspection aid, and inspecting the archive must not rewrite the metric.
  // knowledge-repository-missing is left out too: it says which codebases this machine has cloned,
  // not what is wrong with the tree, so counting it would make the metric differ per machine.
  await recordViolationsBestEffort(
    project,
    result.violations
      .filter((violation) => violation.rule !== "knowledge-repository-missing")
      .map((violation) => ({
        rule: violation.rule,
        target: violation.artifact,
      })),
  );
  // The same report shape the core returns, from the same function: an eval row asserts over what
  // the operator sees, and two builders of one payload is how the two would come to differ.
  const report = detectReport(project, result, includeArchived === true);
  // Workspace mode names the workspace that holds the project in the report; legacy mode adds nothing.
  const workspace = isWorkspaceMode() ? projectWorkspace(project)?.workspace : undefined;
  succeed(workspace === undefined ? report : { ...report, workspace });
}

async function cmdQualityGate(data: any): Promise<void> {
  const { project, files, milestone, task } = data;
  if (!project || !Array.isArray(files)) fail("Missing required: project, files (array of paths)");

  const { projectPath, fileExists, readMarkdown } = await import("./utils/files.js");
  const { parseStackRules, parseLearnedConventions } = await import("./validation/stack-rules.js");
  const { scanFiles, scanConventions } = await import("./validation/quality-gate.js");
  const { config } = await import("./config.js");
  const { join } = await import("node:path");
  const { readEntryLayers } = await import("./workspaces/layers.js");

  if (!(await fileExists(projectPath(project, "project.md")))) fail(`Project "${project}" not found`);

  const rules = parseStackRules(await readMarkdown(projectPath(project, "project.md")));

  // The learned conventions of the engine's base and of every workspace. A layer with no file adds
  // nothing, so with none at all the gate degrades to project anti-patterns.
  const conventions = readEntryLayers(config.instance, engineDirForReading(config), "conventions").flatMap((layer) =>
    parseLearnedConventions(layer.text),
  );

  // Read only the task's files (paths relative to the repo/codebase root). Scoped scan.
  const fileContents: { path: string; content: string }[] = [];
  for (const file of files) {
    const absolute = join(config.rootDir, String(file));
    if (await fileExists(absolute)) {
      fileContents.push({ path: String(file), content: await readMarkdown(absolute) });
    }
  }

  const projectFindings = scanFiles(fileContents, rules.antiPatterns);
  const convention = scanConventions(fileContents, conventions);

  // Design-token adherence, alongside the other two scanners rather than in a separate command: a
  // hardcoded value a token already holds is the same kind of finding as an anti-pattern, and belongs
  // in the same report. A project declaring no design system contributes nothing and costs nothing.
  const { scanDesignSystem } = handedIn(hasPart);
  const adherence = scanDesignSystem === undefined ? { findings: [] } : await scanDesignSystem(project, fileContents, { milestone, task });

  await recordViolationsBestEffort(project, [
    ...projectFindings.map((finding) => ({ rule: finding.token, target: finding.file, source: "project" as const })),
    ...convention.findings.map((finding) => ({ rule: finding.token, target: finding.file, source: "convention" as const })),
    ...adherence.findings.map((finding) => ({ rule: finding.token, target: finding.file, source: "design-adherence" as const })),
  ]);
  succeed({
    project,
    scanned: fileContents.length,
    findings: [...projectFindings, ...convention.findings, ...adherence.findings],
    reviewReminders: convention.reviewReminders,
    ...(adherence.designSystem ? { designSystem: adherence.designSystem } : {}),
    ...(adherence.pin ? { pin: adherence.pin } : {}),
    ...(adherence.uiWork ? { uiWork: adherence.uiWork } : {}),
    ...(scanDesignSystem === undefined ? { notLookedAt: `The design system was not looked at: ${partNotUsed("design")}.` } : {}),
  });
}

async function cmdReviewPlan(data: any): Promise<void> {
  const { project, plan } = data;
  if (!project || !plan) fail("Missing required: project, plan");

  const { projectPath, fileExists } = await import("./utils/files.js");
  const { reviewPlan } = await import("./validation/plan-review.js");

  if (!(await fileExists(projectPath(project, "project.md")))) fail(`Project "${project}" not found`);

  // Read-only draft-quality review of a single plan. No writes.
  const result = await reviewPlan(project, plan);
  succeed(result);
}

// ---------------------------------------------------------------------------
// Self-improving loop (Phase 1 producer): propose / apply-proposal / record-funnel
// ---------------------------------------------------------------------------

/** Resolve a path against the repo root unless it is already absolute. */
function resolveAgainstRoot(rootDir: string, joinFn: (...s: string[]) => string, path: string): string {
  return path.startsWith("/") ? path : joinFn(rootDir, path);
}

/** The instance's skills: the engine's playbooks and each workspace's skills, resolved by name across the layers. */
async function instanceSkills(config: { instance: import("./workspaces/instance.js").LoadedInstance; engineDir: string }) {
  const { resolveNamedItems } = await import("./workspaces/layers.js");
  const { buildLayeredSkillsMap } = await import("./self-improving/skills-map.js");
  const resolved = resolveNamedItems(config.instance, config.engineDir, "skills");
  return { resolved, entries: await buildLayeredSkillsMap(resolved) };
}

/** Where each kind of benchmark data sits for the configured instance. */
async function benchmarkPlacesOf(config: { instance: import("./workspaces/instance.js").LoadedInstance; rootDir: string; engineDir: string; domain: string }) {
  const { benchmarkPlaces } = await import("./workspaces/benchmark-places.js");
  return benchmarkPlaces(config.instance, engineDirForReading(config), config.domain);
}

async function cmdPropose(data: any): Promise<void> {
  const { candidates } = data;
  if (!Array.isArray(candidates)) fail("Missing required: candidates (array of proposal objects)");

  const { propose } = await import("./self-improving/propose.js");
  const { config } = await import("./config.js");
  const { fileExists, readMarkdown } = await import("./utils/files.js");
  const { join } = await import("node:path");

  const substrateFiles: string[] = Array.isArray(data.substrateFiles)
    ? data.substrateFiles.map((file: string) => resolveAgainstRoot(config.rootDir, join, file))
    : [];

  // Operator-owned autonomy config (optional).
  let autonomy;
  const { AUTONOMY_CONFIG_PATH, parseAutonomyConfig } = await import("./self-improving/autonomy.js");
  const autonomyPath = join(config.rootDir, AUTONOMY_CONFIG_PATH);
  if (await fileExists(autonomyPath)) {
    autonomy = parseAutonomyConfig(await readMarkdown(autonomyPath)).config;
  }

  // Recent rejections (soft suppression) + repeat-rejection blacklist (hard
  // suppression) from telemetry. Both optional — absent when no telemetry exists.
  let rejectedKeys;
  let blacklistKeys;
  const { TELEMETRY_DB_PATH, openTelemetryDb } = await import("./self-improving/telemetry.js");
  const { rejectedDedupKeys } = await import("./self-improving/funnel.js");
  const { blacklistedKeys } = await import("./self-improving/blacklist.js");
  const dbPath = resolveAgainstRoot(
    config.rootDir,
    join,
    data.telemetryDb ?? TELEMETRY_DB_PATH,
  );
  if (await fileExists(dbPath)) {
    const db = openTelemetryDb(dbPath);
    try {
      rejectedKeys = rejectedDedupKeys(db);
      blacklistKeys = blacklistedKeys(db, data.blacklistThreshold);
    } finally {
      db.close();
    }
  }

  const result = await propose(candidates, {
    substrateFiles,
    autonomy,
    threshold: data.threshold,
    rejectedKeys,
    blacklistedKeys: blacklistKeys,
  });
  succeed(result);
}

const named = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

async function cmdApplyProposal(data: any): Promise<void> {
  const { proposal, approved, date } = data;
  if (!proposal || approved !== true || !date) {
    fail("Missing required: proposal (object), approved:true, date (YYYY-MM-DD)");
  }

  const { validateProposal } = await import("./self-improving/proposal.js");
  const validation = validateProposal(proposal);
  if (!validation.valid) fail("Proposal validation failed", validation.errors);

  const { keepLearned } = await import("./rules/keep.js");
  const { refuseWholeInput } = await import("./rules/asked.js");
  const { config } = await import("./config.js");
  try {
    refuseWholeInput("apply-proposal", "learned", config.rootDir);
    succeed(await keepLearned({ proposal, date, source: data.source, workspace: named(data.workspace), project: named(data.project), replace: data.replace === true }, config));
  } catch (error: any) {
    fail(error?.message ?? String(error));
  }
}

/**
 * Append one dated record of the repo's metric sources to the tracked series.
 *
 * Capture and backfill are one command because they write the same series: capture measures now,
 * backfill derives the past from the baselines that were actually recorded. A trigger outside the
 * approved cadence is refused rather than recorded — the refusal names `backfill`, because history
 * is derived from what was measured and never invented here.
 *
 * The append is deliberate, so unlike the completion hook a failed write is an error the caller
 * sees: an on-demand capture exists because someone asked for the measurement.
 */
async function cmdSnapshotMetrics(data: any): Promise<void> {
  const { config } = await import("./config.js");
  const { join } = await import("node:path");
  const { METRICS_PATH, appendSnapshot } = await import("./metrics/snapshots.js");
  const { backfillFromRecorded, captureSnapshot } = await import("./metrics/capture.js");

  // Workspace mode passes the mounted workspaces, so capture and backfill cover every one's projects.
  const { workspaceContext } = await import("./workspaces/commands.js");
  if (data?.backfill === true) {
    succeed(await backfillFromRecorded({ rootDir: config.rootDir, projectsDir: config.projectsDir, ...workspaceContext(config.instance) }));
    return;
  }

  const trigger = data?.trigger ?? "on-demand";
  if (!["on-demand", "complete", "wrap-up"].includes(trigger)) {
    fail('Invalid trigger: expected "on-demand", "complete" or "wrap-up" (history is derived with backfill:true)');
  }

  const { homedir } = await import("node:os");
  const { claudeTranscriptRoot } = await import("./utils/claude-transcripts.js");
  // Imports what is new first, as usage-report does, so the usage block covers the latest work.
  const record = await captureSnapshot({
    rootDir: config.rootDir,
    // A getter, so the engine folder is resolved inside the guard of the one source that reads it.
    get engineDir() {
      return config.engineDir;
    },
    instance: config.instance,
    projectsDir: config.projectsDir,
    ...workspaceContext(config.instance),
    trigger,
    ts: new Date().toISOString(),
    transcriptRoot: claudeTranscriptRoot(homedir()),
  });
  // Deliberate capture, so unlike the completion hook a failed append is an error the caller sees.
  const written = await appendSnapshot(join(config.rootDir, METRICS_PATH), record);
  if (!written) fail(`Could not append to ${METRICS_PATH}`);
  succeed({ snapshot: record, store: METRICS_PATH });
}

/**
 * Import what is new in the host's transcripts into the agent-event store.
 *
 * On demand only: no hook runs this, so sessions do no work for metrics, and what it costs is paid
 * when someone asks — which is why it reports its own duration. Read-only over the transcripts; it
 * writes the event store and its cursor, and nothing at all on a dry run.
 */
async function cmdImportTranscripts(data: any): Promise<void> {
  const { config } = await import("./config.js");
  const { join } = await import("node:path");
  const { homedir } = await import("node:os");
  const { AGENT_EVENTS_DIR } = await import("./metrics/agent-event-store.js");
  const { claudeTranscriptRoot } = await import("./utils/claude-transcripts.js");
  const { importTranscripts } = await import("./metrics/import.js");
  const { DATA_POINT_REVIEWS_PATH } = await import("./metrics/data-point-reviews.js");

  const { dir, dryRun, since } = data ?? {};
  if (dir !== undefined && (typeof dir !== "string" || dir === "")) fail("dir must be a directory name or path");
  if (since !== undefined && (typeof since !== "string" || Number.isNaN(Date.parse(since)))) {
    fail("since must be an ISO date or timestamp");
  }

  const started = Date.now();
  const transcriptRoot = claudeTranscriptRoot(homedir());
  const result = await importTranscripts({
    transcriptRoot,
    storeDir: join(config.rootDir, AGENT_EVENTS_DIR),
    dir,
    dryRun: dryRun === true,
    since,
    reviewsPath: join(config.rootDir, DATA_POINT_REVIEWS_PATH),
  });
  succeed({ transcriptRoot, store: AGENT_EVENTS_DIR, ...result, durationMs: Date.now() - started });
}

/**
 * Report where agent work goes, from the agent-event store.
 *
 * Run on demand by the operator; nothing runs it from a hook and nothing puts it into a session, so
 * it costs tokens only when someone reads it, and `limit` bounds how many. It imports what the host
 * has written since the last import before reading, and reports that import's duration, so the
 * cost of keeping the store fresh stays visible.
 */
async function cmdUsageReport(data: any): Promise<void> {
  const { config } = await import("./config.js");
  const { join } = await import("node:path");
  const { homedir } = await import("node:os");
  const { AGENT_EVENTS_DIR } = await import("./metrics/agent-event-store.js");
  const { claudeTranscriptRoot } = await import("./utils/claude-transcripts.js");
  const { buildUsageReport, parseUsageReportRequest, renderUsageReportText } = await import("./metrics/report/index.js");

  const parsed = parseUsageReportRequest(data ?? {});
  if ("field" in parsed) fail(`${parsed.field} ${parsed.reason}`, { field: parsed.field });
  const { request } = parsed;

  const { workspaceContext } = await import("./workspaces/commands.js");
  const report = await buildUsageReport({
    rootDir: config.rootDir,
    projectsDir: config.projectsDir,
    ...workspaceContext(config.instance),
    storeDir: join(config.rootDir, AGENT_EVENTS_DIR),
    transcriptRoot: claudeTranscriptRoot(homedir()),
    filters: request.filters,
    sections: request.sections,
    limit: request.limit,
    noImport: request.noImport,
  });
  if (request.format === "text") {
    process.stdout.write(renderUsageReportText(report));
    process.exit(0);
  }
  succeed(report);
}

/**
 * Record the operator's decision on a data point due for review.
 *
 * Only the operator decides: an agent offers what is due (the usage-report review section, during
 * reflect) and records the answer here. Appended, never edited, so a later decision overrides an
 * earlier one without losing it.
 */
async function cmdReviewDataPoint(data: any): Promise<void> {
  const { config } = await import("./config.js");
  const { join } = await import("node:path");
  const { DATA_POINT_REVIEWS_PATH, appendDataPointReview, checkDataPointReview, dataPointStates, readDataPointReviews } =
    await import("./metrics/data-point-reviews.js");

  const checked = checkDataPointReview(data ?? {}, new Date().toISOString().slice(0, 10));
  if ("field" in checked) fail(`${checked.field} ${checked.reason}`, { field: checked.field });
  const { review } = checked;

  const storePath = join(config.rootDir, DATA_POINT_REVIEWS_PATH);
  if (!(await appendDataPointReview(storePath, review))) fail(`Could not append to ${DATA_POINT_REVIEWS_PATH}`);
  const { reviews } = await readDataPointReviews(storePath);
  const status = dataPointStates(reviews, review.date).find((point) => point.name === review.name);
  succeed({ review, store: DATA_POINT_REVIEWS_PATH, state: status?.state, nextReview: status?.nextReview });
}

/**
 * Record one operator question a session answered, with how well it was served.
 *
 * The wrap-up capture point, and the half `query-graph` logging cannot reach: the questions that
 * never went to the graph are exactly the ones worth keeping, and only the session that answered
 * one can judge how well it did. `quality` is checked against the four judgements rather than taken
 * free-form, so the field can be counted later; the question itself is stored as given, lazy
 * phrasing included, because the phrasing is the data.
 */
async function cmdRecordQuestion(data: any): Promise<void> {
  const { question, date } = data;
  if (!question || !date) fail("Missing required: question (verbatim), date (YYYY-MM-DD)");
  const quality = data.quality;
  if (quality !== undefined && !["good", "partial", "poor", "unanswered"].includes(quality)) {
    fail('Invalid quality: expected "good", "partial", "poor" or "unanswered"');
  }

  const { QUESTIONS_PATH, QUESTION_SOURCE_KINDS, appendQuestion } = await import("./activity/questions.js");
  if (data.sourceKind !== undefined && !QUESTION_SOURCE_KINDS.includes(data.sourceKind)) {
    fail('Invalid sourceKind: expected "knowledge", "code" or "none"');
  }
  if (data.gap !== undefined && typeof data.gap !== "boolean") fail("Invalid gap: expected true or false");
  if (data.closesGap !== undefined && (typeof data.closesGap !== "string" || data.closesGap === "")) {
    fail("Invalid closesGap: expected the ts of the gap record it resolves");
  }
  const { config } = await import("./config.js");
  const { join } = await import("node:path");

  // Wrap-up capture is deliberate, so unlike the query-graph seam a failed write here is an error
  // the caller should see: the operator asked for this record to exist.
  // A record dated today defaults to the current instant, so two same-day asks never share a ts and
  // one closesGap cannot close both; a backdated record keeps midnight of its date. "Today" allows a
  // day either side of the UTC date, so a caller's local date near midnight still counts.
  const now = new Date().toISOString();
  const daysFromToday = Math.abs(Date.parse(`${date}T00:00:00Z`) - Date.parse(`${now.slice(0, 10)}T00:00:00Z`)) / 86_400_000;
  const record = {
    ts: data.timestamp ?? (daysFromToday <= 1 ? now : `${date}T00:00:00Z`),
    question: String(question),
    source: "wrap-up" as const,
    ...(data.project === undefined ? {} : { project: String(data.project) }),
    ...(data.answeredBy === undefined ? {} : { answeredBy: String(data.answeredBy) }),
    ...(quality === undefined ? {} : { quality }),
    ...(data.note === undefined ? {} : { note: String(data.note) }),
    ...(data.sourceKind === undefined ? {} : { sourceKind: data.sourceKind }),
    ...(data.gap === undefined ? {} : { gap: data.gap }),
    ...(data.closesGap === undefined ? {} : { closesGap: data.closesGap }),
  };
  const written = await appendQuestion(join(config.rootDir, QUESTIONS_PATH), record);
  if (!written) fail(`Could not append to ${QUESTIONS_PATH}`);

  succeed({ recorded: record, store: QUESTIONS_PATH });
}

/** The open knowledge gaps in the questions store, grouped by project; read-only. */
async function cmdKnowledgeGaps(data: any): Promise<void> {
  if (data.since !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(data.since))) fail("Invalid since: expected YYYY-MM-DD");
  const { QUESTIONS_PATH, readQuestions, openGaps, gapsByProject } = await import("./activity/questions.js");
  const { config } = await import("./config.js");
  const { join } = await import("node:path");
  const { questions, skipped } = await readQuestions(join(config.rootDir, QUESTIONS_PATH));
  const gaps = openGaps(questions, {
    ...(data.project === undefined ? {} : { project: String(data.project) }),
    ...(data.since === undefined ? {} : { since: String(data.since) }),
  });
  succeed({ store: QUESTIONS_PATH, total: gaps.length, projects: gapsByProject(gaps), skipped });
}

/**
 * The knowledge roots for a project's workspace (the root is always explicit, so a workspace at any
 * depth works). With no project, workspace mode also lists the mounted workspaces, so a search over
 * every project covers all of them.
 */
async function knowledgeRoots(project?: string): Promise<import("./knowledge/layout.js").KnowledgeRoots> {
  const { config } = await import("./config.js");
  const { projectsDirFor } = await import("./utils/files.js");
  const { workspaceContext } = await import("./workspaces/commands.js");
  return {
    rootDir: config.rootDir,
    projectsDir: project === undefined ? config.projectsDir : projectsDirFor(project),
    codebasesDir: config.codebasesDir,
    ...workspaceContext(config.instance),
  };
}

/** Scaffold a project's knowledge/ directory; additive only, so a second run changes nothing. */
async function cmdKnowledgeScaffold(data: any): Promise<void> {
  if (!data.project) fail("Missing required: project");
  if (data.topics !== undefined && !Array.isArray(data.topics)) fail("Invalid topics: expected a list of kebab-case topic names");
  const { scaffoldKnowledge } = await import("./knowledge/scaffold.js");
  try {
    succeed(await scaffoldKnowledge(await knowledgeRoots(String(data.project)), String(data.project), data.topics ?? []));
  } catch (error) {
    fail((error as Error).message);
  }
}

/** Save the pages a session wrote for the person's one yes, or, given no pages, name the topics the knowledge base lacks; neither writes into it. */
async function cmdKnowledgePropose(data: any): Promise<void> {
  if (!data.project) fail("Missing required: project");
  const { config } = await import("./config.js");
  const { findProject } = await import("./workspaces/resolve.js");
  try {
    const roots = await knowledgeRoots(String(data.project));
    if (data.pages === undefined) {
      const { lackingTopics } = await import("./knowledge/topics.js");
      succeed({ project: data.project, lacks: await lackingTopics(roots, String(data.project), undefined, undefined, data.copy) });
    }
    const { proposeKnowledge } = await import("./knowledge/propose.js");
    const { savedAnswer } = await import("./rules/keep.js");
    const found = findProject(config.instance, String(data.project));
    const place = found === null || config.instance.mode !== "instance" ? "this install" : `the workspace ${found.workspace} (${found.boundary})`;
    const beside = {};
    const input = await proposeKnowledge(data, { ...roots, place }, undefined, beside);
    succeed({ ...savedAnswer({ kind: "knowledge", input }, config), ...beside });
  } catch (error) {
    fail((error as Error).message);
  }
}

/** Work out what carrying pages would do and save it for the person's one yes. */
async function cmdKnowledgePlace(data: any): Promise<void> {
  if (!data.project || !data.to) fail("Missing required: project, to");
  const { config } = await import("./config.js");
  const { findProject } = await import("./workspaces/resolve.js");
  const { planCarry } = await import("./knowledge/carry.js");
  const { savedAnswer } = await import("./rules/keep.js");
  try {
    const found = findProject(config.instance, String(data.project));
    const place = found === null || config.instance.mode !== "instance" ? "this install" : `the workspace ${found.workspace} (${found.boundary})`;
    const input = await planCarry(data, { ...(await knowledgeRoots(String(data.project))), place });
    succeed(savedAnswer({ kind: "knowledge-carry", input }, config));
  } catch (error) {
    fail((error as Error).message);
  }
}

/**
 * Search knowledge pages by text and alias, no model. Printed compact rather than indented: the
 * budget is measured on the serialised hits, and this output lands in an asking agent's context.
 */
async function cmdKnowledgeSearch(data: any): Promise<void> {
  const { searchKnowledge } = await import("./knowledge/search.js");
  try {
    const result = await searchKnowledge(await knowledgeRoots(data.project === undefined ? undefined : String(data.project)), {
      query: data.query,
      ...(data.project === undefined ? {} : { project: String(data.project) }),
      limit: data.limit,
      budget: data.budget,
    });
    console.log(JSON.stringify(result));
    process.exit(0);
  } catch (error) {
    fail((error as Error).message);
  }
}

/** Knowledge drift from git history alone; exit 0 whatever the pages' status, 1 only for a missing project. */
async function cmdKnowledgeDrift(data: any): Promise<void> {
  if (!data.project) fail("Missing required: project");
  const { knowledgeDrift } = await import("./knowledge/drift.js");
  try {
    succeed(await knowledgeDrift(await knowledgeRoots(String(data.project)), String(data.project), data.copy));
  } catch (error) {
    fail((error as Error).message);
  }
}

/** Plan a benchmark round, or run a confirmed plan; only a plan id spends model tokens. */
async function cmdBenchmarkRun(data: any): Promise<void> {
  const { config } = await import("./config.js");
  const { homedir } = await import("node:os");
  const { join } = await import("node:path");
  const { benchmarkRun } = await import("./benchmark/runner.js");
  const { claudeTranscriptRoot } = await import("./utils/claude-transcripts.js");
  try {
    succeed(
      await benchmarkRun(data, {
        benchmarksDir: await benchmarkPlacesOf(config),
        harnessDir: config.rootDir,
        engineVersion: packageVersion(),
        codebasesDir: config.codebasesDir,
        runsRoot: config.benchmarkRunsDir,
        transcriptRoot: claudeTranscriptRoot(homedir()),
        install: config.instance,
        progress: (line) => process.stderr.write(`${line}\n`),
      }),
    );
  } catch (error) {
    fail((error as Error).message);
  }
}

/** Write a code task from a closed plan task. */
async function cmdBenchmarkTaskScaffold(data: any): Promise<void> {
  const { config } = await import("./config.js");
  const { join } = await import("node:path");
  const { scaffoldTask } = await import("./benchmark/scaffold.js");
  const { projectsDirFor } = await import("./utils/files.js");
  const { findProject } = await import("./workspaces/resolve.js");
  try {
    succeed(
      await scaffoldTask(data, {
        benchmarksDir: await benchmarkPlacesOf(config),
        ...(typeof data?.project === "string" ? { workspace: findProject(config.instance, data.project)?.workspace } : {}),
        projectsDir: typeof data?.project === "string" ? projectsDirFor(data.project) : config.projectsDir,
        codebasesDir: config.codebasesDir,
        harnessDir: config.rootDir,
      }),
    );
  } catch (error) {
    fail((error as Error).message);
  }
}

/** Run a code task's hidden tests at its base and shipped commits and record whether it measures anything. */
async function cmdBenchmarkTaskCheck(data: any): Promise<void> {
  const { config } = await import("./config.js");
  const { join } = await import("node:path");
  const { checkTask } = await import("./benchmark/task-check.js");
  try {
    succeed(
      await checkTask(data, {
        benchmarksDir: await benchmarkPlacesOf(config),
        codebasesDir: config.codebasesDir,
        harnessDir: config.rootDir,
        runsRoot: config.benchmarkRunsDir,
      }),
    );
  } catch (error) {
    fail((error as Error).message);
  }
}

/** List the live benchmark runs; read-only. */
async function cmdBenchmarkStatus(): Promise<void> {
  const { config } = await import("./config.js");
  const { listLiveRuns } = await import("./benchmark/live-runs.js");
  succeed({ live: await listLiveRuns(config.benchmarkRunsDir) });
}

/** Stop the live benchmark runs, or the one named. */
async function cmdBenchmarkStop(data: any): Promise<void> {
  const { config } = await import("./config.js");
  const { stopLiveRuns } = await import("./benchmark/live-runs.js");
  if (data?.run !== undefined && typeof data.run !== "string") fail("Invalid run: expected a run id");
  succeed(await stopLiveRuns(config.benchmarkRunsDir, data?.run));
}

/** Report a benchmark round from its records; read-only. */
async function cmdBenchmarkReport(data: any): Promise<void> {
  const { config } = await import("./config.js");
  const { join } = await import("node:path");
  const { buildRoundReport, renderRoundFiguresText, renderRoundReportText, roundFigures } = await import("./benchmark/report.js");
  const request = data ?? {};
  if (request.format !== undefined && request.format !== "text" && request.format !== "json") {
    fail("Invalid format: expected text or json");
  }
  if (request.figuresOnly !== undefined && typeof request.figuresOnly !== "boolean") fail("Invalid figuresOnly: expected true or false");
  try {
    const report = await buildRoundReport(request, {
      benchmarksDir: await benchmarkPlacesOf(config),
      budgetTokens: config.benchmarkRoundBudgetTokens,
    });
    const figures = request.figuresOnly === true ? roundFigures(report) : undefined;
    if (request.format === "json") succeed(figures ?? report);
    process.stdout.write(figures === undefined ? renderRoundReportText(report) : renderRoundFiguresText(figures));
    process.exit(0);
  } catch (error) {
    fail((error as Error).message);
  }
}

/** The night shift's files and clock, shared by the commands that only read or write them. */
async function nightFilesContext() {
  const { config } = await import("./config.js");
  const { nightPaths } = await import("./night/paths.js");
  const { createClock } = await import("./utils/clock.js");
  return { config, paths: nightPaths(config.nightShiftDir), now: createClock() };
}

/** Queue a benchmark plan for the night, list the queue or remove an entry; starts nothing. */
async function cmdNightQueue(data: unknown): Promise<void> {
  const { join } = await import("node:path");
  const { nightQueue } = await import("./night/queue.js");
  const { config, paths, now } = await nightFilesContext();
  try {
    succeed(
      await nightQueue((data ?? {}) as Record<string, unknown>, {
        paths,
        now,
        benchmarksDir: await benchmarkPlacesOf(config),
        harnessDir: config.rootDir,
        engineVersion: packageVersion(),
      }),
    );
  } catch (error) {
    fail((error as Error).message);
  }
}

/** Skip a night, or undo the skip. */
async function cmdNightSkip(data: unknown): Promise<void> {
  const { nightSkip } = await import("./night/queue.js");
  const { paths, now } = await nightFilesContext();
  try {
    succeed(await nightSkip((data ?? {}) as Record<string, unknown>, { paths, now }));
  } catch (error) {
    fail((error as Error).message);
  }
}

/** Set the weekly ceiling for the current window. */
async function cmdNightWeeklyOverride(data: unknown): Promise<void> {
  const { nightWeeklyOverride } = await import("./night/queue.js");
  const { paths, now } = await nightFilesContext();
  try {
    succeed(await nightWeeklyOverride((data ?? {}) as Record<string, unknown>, { paths, now }));
  } catch (error) {
    fail((error as Error).message);
  }
}

/** Run a night, or plan one with dryRun; a night with a queued plan spends model tokens inside the budget gate. */
async function cmdNightShiftRun(data: unknown): Promise<void> {
  const { join } = await import("node:path");
  const { homedir } = await import("node:os");
  const { runNight } = await import("./night/runner.js");
  const { claudeTranscriptRoot } = await import("./utils/claude-transcripts.js");
  const { playbooksHome } = await import("./self-improving/paths.js");
  const { config, paths, now } = await nightFilesContext();
  try {
    const { resolved } = await instanceSkills(config);
    const result = await runNight((data ?? {}) as Record<string, unknown>, {
      rootDir: config.rootDir,
      engineDir: config.engineDir,
      paths,
      workRoot: config.nightShiftWorkDir,
      now,
      environment: process.env,
      benchmarksDir: await benchmarkPlacesOf(config),
      harnessDir: config.rootDir,
      engineVersion: packageVersion(),
      codebasesDir: config.codebasesDir,
      runsRoot: config.benchmarkRunsDir,
      transcriptRoot: claudeTranscriptRoot(homedir()),
      install: config.instance,
      progress: (line) => process.stderr.write(`${line}\n`),
      compaction: {
        instance: config.instance,
        cliPath: join(config.engineDir, "mcp-server", "dist", "cli.js"),
        playbookPath:
          resolved.items.find((item) => item.name === "compact-memory")?.file ?? join(playbooksHome(config.engineDir), "compact-memory", "SKILL.md"),
      },
    });
    succeed({
      date: result.date,
      dryRun: result.dryRun,
      ...(result.skipped === undefined ? {} : { skipped: result.skipped }),
      jobs: result.dryRun ? result.plan.jobs : result.records.map((record) => ({ jobId: record.jobId, outcome: record.outcome, ...(record.skipRule === undefined ? {} : { skipRule: record.skipRule }) })),
      changes: result.changes,
      ...(result.reportPath === undefined ? {} : { report: result.reportPath }),
    });
  } catch (error) {
    fail((error as Error).message);
  }
}

/**
 * Run a heavy job sized to the machine: a test suite split into shards that fit, anything else once
 * its estimate fits. Exits with the job's own code, or 75 when it could not start.
 */
async function cmdHeavyRun(data: unknown): Promise<void> {
  const { config } = await import("./config.js");
  const { findProject } = await import("./workspaces/resolve.js");
  const { parseHeavyRunInput, runHeavy, formatSummary } = await import("./heavy/run.js");
  const { HOOK_VARIABLES, NIGHT_ENDS_VARIABLE } = await import("./tests-for/run.js");
  delete process.env[NIGHT_ENDS_VARIABLE];
  const { runAndRemember } = await import("./tests-for/whole-pass.js");
  let parsed: ReturnType<typeof parseHeavyRunInput>;
  try {
    parsed = parseHeavyRunInput(data ?? {}, process.cwd());
  } catch (error) {
    fail((error as Error).message);
  }
  const { request, format } = parsed;
  // Writing to a terminal that has closed fails, which must not end the runner before it has ended its job.
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
  // In json format stdout carries only the summary, so the job's stdout and the runner's lines go to stderr.
  const toStdout = format === "text";
  const write = (chunk: string): void => {
    (toStdout ? process.stdout : process.stderr).write(chunk);
  };
  const { workspaceFinder } = await import("./heavy/workspace.js");
  const places = { rootDir: config.rootDir, codebasesDir: config.codebasesDir, projectDir: (project: string) => findProject(config.instance, project)?.dir ?? null };
  const run = () =>
    runHeavy(request, {
      workspaceOf: workspaceFinder(config.instance, places),
      registryDir: config.heavyJobsDir,
      headroomMb: config.heavyHeadroomMb,
      estimates: config.heavyJobEstimates,
      print: (line) => write(`${line}\n`),
      sink: { stdout: write, stderr: (chunk) => process.stderr.write(chunk) },
    });
  const summary = await runAndRemember(request, run, {
    rootDir: config.rootDir,
    codebasesDir: config.codebasesDir,
    projectDir: (project: string) => findProject(config.instance, project)?.dir ?? null,
    cliPath: fileURLToPath(import.meta.url),
    hookVariables: HOOK_VARIABLES.filter((name) => process.env[name] !== undefined),
    say: (line) => void process.stderr.write(`${line}\n`),
  });
  if (format === "json") process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  else process.stdout.write(`${formatSummary(summary)}\n`);
  process.exit(summary.exitCode);
}

/** Pick the tests of a project's change; with run, run them through the heavy-job runner and remember what passed. */
async function cmdTestsFor(data: unknown): Promise<void> {
  const { config } = await import("./config.js");
  const { findProject } = await import("./workspaces/resolve.js");
  const { testsForListing, parseTestsForInput, TestsForRefusal } = await import("./tests-for/command.js");
  const { NIGHT_ENDS_VARIABLE, heavyJobRunner, testsForRun } = await import("./tests-for/run.js");
  // Taken out of the environment at once, so that no job started from here reads itself as the night's.
  const nightEnds = Date.parse(process.env[NIGHT_ENDS_VARIABLE] ?? "");
  delete process.env[NIGHT_ENDS_VARIABLE];
  const context = {
    rootDir: config.rootDir,
    codebasesDir: config.codebasesDir,
    projectDir: (project: string) => findProject(config.instance, project)?.dir ?? null,
    cliPath: fileURLToPath(import.meta.url),
  };
  try {
    const input = parseTestsForInput(data ?? {});
    if (input.seen === true) {
      const { markNightFailuresSeen } = await import("./tests-for/night-failed.js");
      succeed({ project: input.project, seen: await markNightFailuresSeen(config.rootDir, input.project) });
    }
    if ((data as { run?: unknown } | null)?.run !== true) succeed(await testsForListing(data ?? {}, context));
    const { workspaceFinder } = await import("./heavy/workspace.js");
    const runJob = heavyJobRunner(
      { registryDir: config.heavyJobsDir, headroomMb: config.heavyHeadroomMb, estimates: config.heavyJobEstimates, workspaceOf: workspaceFinder(config.instance, context) },
      (text) => void process.stdout.write(text),
    );
    if (!Number.isNaN(nightEnds) && input.all === true && input.folder === undefined) {
      const { runNight } = await import("./tests-for/night-run.js");
      const night = await runNight(input.project, context, { runJob, say: (line) => console.log(line) }, nightEnds);
      process.stdout.write(`${night.lines.join("\n")}\n`);
      process.exit(night.exitCode);
    }
    const answer = await testsForRun(data ?? {}, context, { runJob, say: (line) => console.log(line) });
    process.stdout.write(`${JSON.stringify(answer, null, 2)}\n`);
    process.exit(answer.exitCode);
  } catch (error) {
    if (error instanceof TestsForRefusal) fail(error.message, error.problems.length > 0 ? { problems: error.problems } : undefined);
    fail((error as Error).message);
  }
}

/** The names an env file in a project's codebase defines, and the host of a value that is an address; never a value. */
async function cmdEnvNames(data: unknown): Promise<void> {
  const { config } = await import("./config.js");
  const { findProject } = await import("./workspaces/resolve.js");
  const { envNames, EnvNamesRefusal } = await import("./secrets/env-names.js");
  try {
    succeed(await envNames(data ?? {}, { codebasesDir: config.codebasesDir, projectExists: (project) => findProject(config.instance, project) !== null }));
  } catch (error) {
    if (error instanceof EnvNamesRefusal) fail(error.message);
    throw error;
  }
}

/** Make the page of what changed in a project's code: the change is read from git, the page and its record written under assistant/what-changed/. */
async function cmdWhatChanged(data: unknown): Promise<void> {
  const { config } = await import("./config.js");
  const { loadSettings } = await import("./config-root.js");
  const { findProject } = await import("./workspaces/resolve.js");
  const { listMilestones } = await import("./tools/list-milestones.js");
  const { writeWhatChanged, WhatChangedRefusal } = await import("./what-changed/write.js");
  try {
    succeed(
      await writeWhatChanged(data ?? {}, {
        rootDir: config.rootDir,
        codebasesDir: config.codebasesDir,
        projectExists: (project) => findProject(config.instance, project) !== null,
        milestoneNames: async (project) => Object.values(await listMilestones(project)).flat(),
        editorSetting: loadSettings(config.rootDir).whatChangedEditor,
      }),
    );
  } catch (error) {
    if (error instanceof WhatChangedRefusal) fail(error.message, { problems: error.problems });
    fail((error as Error).message);
  }
}

/** Inventory a project's worktrees, branches, servers, containers and test data; read-only, fetches only when asked. */
async function cmdHousekeeping(data: unknown): Promise<void> {
  const { config } = await import("./config.js");
  const { parseHousekeepingInput, buildHousekeepingReport, renderHousekeepingText } = await import("./housekeeping/index.js");
  try {
    const input = parseHousekeepingInput(data ?? {});
    const { projectsDirFor, projectWorkspace, isWorkspaceMode } = await import("./utils/files.js");
    const workspace = isWorkspaceMode() ? projectWorkspace(input.project)?.workspace : undefined;
    const report = await buildHousekeepingReport(input, { rootDir: config.rootDir, projectsDir: projectsDirFor(input.project), codebasesDir: config.codebasesDir, now: new Date(), ...(workspace === undefined ? {} : { workspace }) });
    if (input.format === "text") console.log(renderHousekeepingText(report, config.codebasesDir));
    else succeed(report);
  } catch (error) {
    fail((error as Error).message);
  }
}

/** One change of the owner's settings for rules, said before and after. */
async function cmdProposalSave(data: unknown): Promise<void> {
  const { config } = await import("./config.js");
  const { proposalSave } = await import("./rules/keep.js");
  try {
    succeed(await proposalSave(data, config));
  } catch (error: any) {
    fail(error?.message ?? String(error));
  }
}

async function cmdHandOver(data: unknown): Promise<void> {
  const { config } = await import("./config.js");
  const { makeHandOver } = await import("./hand-over/make.js");
  try {
    succeed(await makeHandOver(data, config));
  } catch (error: any) {
    fail(error?.message ?? String(error));
  }
}

async function cmdHandOverIn(data: unknown): Promise<void> {
  const { config } = await import("./config.js");
  const { handOverIn } = await import("./hand-over/receive.js");
  try {
    succeed(handOverIn(data, config.rootDir));
  } catch (error: any) {
    fail(error?.message ?? String(error));
  }
}

async function cmdHandOverAnswer(data: unknown): Promise<void> {
  const { config } = await import("./config.js");
  const { handOverAnswer } = await import("./hand-over/receive.js");
  try {
    succeed(await handOverAnswer(data, config));
  } catch (error: any) {
    fail(error?.message ?? String(error));
  }
}

async function cmdHandOverBack(): Promise<void> {
  const { config } = await import("./config.js");
  const { handOverBack } = await import("./hand-over/back.js");
  try {
    succeed(handOverBack(config.rootDir));
  } catch (error: any) {
    fail(error?.message ?? String(error));
  }
}

async function cmdHandOverOpen(data: unknown): Promise<void> {
  // Before anything is read: what it prints holds the names.
  const { agentVariableOf } = await import("./utils/agent-session.js");
  const { STARTED_SESSION_VARIABLE } = await import("./tests-for/send-back.js");
  const agent = agentVariableOf(process.env, [STARTED_SESSION_VARIABLE]);
  if (agent !== undefined) fail(`hand-over-open prints names, and ${agent} says an agent is running it. Type it in your own terminal.`);
  if (!process.stdin.isTTY || !process.stdout.isTTY) fail("hand-over-open prints names, so it answers only at a terminal where a person reads it. Type it in your own terminal.");
  const { config } = await import("./config.js");
  const { handOverOpen } = await import("./hand-over/back.js");
  try {
    process.stdout.write(handOverOpen(data, config.rootDir));
  } catch (error: any) {
    fail(error?.message ?? String(error));
  }
}

async function cmdRulesNote(data: any): Promise<void> {
  const { config } = await import("./config.js");
  const { noteRule } = await import("./rules/follow.js");
  const session = data?.session ?? process.env.CLAUDE_CODE_SESSION_ID;
  try {
    succeed({ noted: noteRule({ ...data, ...(session === undefined ? {} : { session }) }, { rootDir: config.rootDir, engineDir: config.engineDir }) });
  } catch (error: any) {
    fail(error?.message ?? String(error));
  }
}

async function cmdRulesPropose(data: unknown): Promise<void> {
  const { config } = await import("./config.js");
  const { proposeRule } = await import("./rules/propose.js");
  try {
    succeed(await proposeRule(data, config));
  } catch (error: any) {
    fail(error?.message ?? String(error));
  }
}

async function cmdRulesSigns(data: unknown): Promise<void> {
  const { config } = await import("./config.js");
  const { countAskedSigns } = await import("./rules/trial.js");
  try {
    succeed(await countAskedSigns(data, { rootDir: config.rootDir, engineDir: config.engineDir }));
  } catch (error: any) {
    fail(error?.message ?? String(error));
  }
}

async function cmdRulesMoveCheck(data: unknown): Promise<void> {
  const input = onlyFields(data, "rules-move-check", ["plan"]);
  if (typeof input.plan !== "string" || input.plan.trim() === "") fail("Invalid rules-move-check input: plan must be the path of the plan's file");
  const { config } = await import("./config.js");
  const { moveCheck, MoveRefusal } = await import("./rules/move.js");
  try {
    succeed(await moveCheck(input.plan as string, config.instance, { rootDir: config.rootDir, engineDir: config.engineDir }));
  } catch (error) {
    fail((error as Error).message, error instanceof MoveRefusal ? { refusals: error.refusals } : undefined);
  }
}

async function cmdRulesMoveSave(data: unknown): Promise<void> {
  const { config } = await import("./config.js");
  const { saveMoveGroup } = await import("./rules/move-save.js");
  const { MoveRefusal } = await import("./rules/move.js");
  try {
    succeed(await saveMoveGroup(data, config));
  } catch (error) {
    fail((error as Error).message, error instanceof MoveRefusal ? { refusals: error.refusals } : undefined);
  }
}

async function cmdRulesMoveBack(data: unknown): Promise<void> {
  const { config } = await import("./config.js");
  const { saveMoveBack } = await import("./rules/move-save.js");
  try {
    succeed(await saveMoveBack(data, config));
  } catch (error) {
    fail((error as Error).message);
  }
}

async function cmdKeep(data: unknown): Promise<void> {
  const { config } = await import("./config.js");
  const { keep } = await import("./rules/keep.js");
  const { refuseUnasked } = await import("./rules/asked.js");
  try {
    refuseUnasked(data, config.rootDir);
    succeed(await keep(data, config, handedIn(hasPart).core));
  } catch (error: any) {
    fail(error?.message ?? String(error));
  }
}

async function cmdRulesSet(data: unknown): Promise<void> {
  const { config } = await import("./config.js");
  const { parseSetInput, rulesSet, RulesSetRefusal } = await import("./rules/set.js");
  const { refuseWholeInput } = await import("./rules/asked.js");
  const { ProposalFault } = await import("./rules/proposals.js");
  try {
    refuseWholeInput("rules-set", "rules-settings", config.rootDir);
    succeed(rulesSet(parseSetInput(data), { rootDir: config.rootDir, engineDir: config.engineDir }));
  } catch (error) {
    if (error instanceof RulesSetRefusal || error instanceof ProposalFault) fail(error.message);
    throw error;
  }
}

/** The rules a listener's last step called, kept when more applied than a hook's text could name. */
async function cmdRulesCalled(data: unknown): Promise<void> {
  const input = onlyFields(data, "rules-called", ["listener"]);
  if (typeof input.listener !== "string" || input.listener.trim() === "") fail("Invalid rules-called input: listener must be the name the hook's text gives");
  const { config } = await import("./config.js");
  const { readCalled } = await import("./rules/moments.js");
  const called = readCalled(config.rootDir, input.listener as string);
  if (called === null) fail(`No list of rules is kept for ${input.listener as string}: every rule its last step called was said or named in the hook's text.`);
  succeed({ listener: input.listener, at: called.at, count: called.rules.length, rules: called.rules });
}

/** The status of the rules, read only; with short, the lines a session's start says, or nothing, with the sheet made again when it is behind and a codebase that came since given its pointers. */
async function cmdRulesStatus(data: unknown): Promise<void> {
  const input = onlyFields(data, "rules-status", ["short"]);
  if (input.short !== undefined && typeof input.short !== "boolean") fail("Invalid rules-status input: short must be true or false");
  const { config } = await import("./config.js");
  const { rulesStatus, startLines } = await import("./rules/status.js");
  const places = { rootDir: config.rootDir, engineDir: config.engineDir };
  if (input.short === true) {
    const lines = startLines(places);
    return finishWith(0, "stdout", lines.length === 0 ? "" : `${lines.join("\n")}\n`);
  }
  succeed(rulesStatus(places));
}

/** Print, then end through the one shared exit. */
function finishWith(code: number, stream: "stdout" | "stderr", text: string): never {
  process[stream].write(text);
  return process.exit(code);
}

/** Resolve a command's `root` argument against the repository root: omitted means the repository itself. */
async function productRoot(data: unknown, name: string): Promise<{ rootDir: string; root: string }> {
  const { config } = await import("./config.js");
  const { resolve } = await import("node:path");
  const requested = (data as { root?: unknown } | null)?.root;
  if (requested !== undefined && (typeof requested !== "string" || requested.trim() === "")) fail(`Invalid ${name} input: root must be a non-empty string`);
  return { rootDir: config.rootDir, root: resolve(config.rootDir, (requested as string | undefined) ?? ".") };
}

/** Reject fields a product command does not take, so a typo is an error rather than a silent default. */
function onlyFields(data: unknown, name: string, allowed: string[]): Record<string, unknown> {
  const input = (data ?? {}) as Record<string, unknown>;
  const unknown = Object.keys(input).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) fail(`Invalid ${name} input: unknown field ${unknown.join(", ")} (allowed: ${allowed.join(", ")})`);
  return input;
}

/** Classify every file of a root through the engine manifest; read-only. Exit 1 while a path is unclassified. */
async function cmdProductClassify(data: unknown): Promise<void> {
  const input = onlyFields(data, "product-classify", ["root", "show"]);
  const { rootDir, root } = await productRoot(input, "product-classify");
  const show = input.show ?? [];
  const classes = ["engine", "instance", "neutralized", "unclassified"];
  if (!Array.isArray(show) || show.some((item) => typeof item !== "string" || !classes.includes(item))) {
    fail(`Invalid product-classify input: show must list some of ${classes.join(", ")}`);
  }
  const { loadManifest } = await import("./product/manifest.js");
  const { classifyTree, pathsOfClass } = await import("./product/classify.js");
  try {
    const manifest = await loadManifest(rootDir);
    const { report, files } = await classifyTree(root, manifest);
    const paths = Object.fromEntries((show as Array<"engine" | "instance" | "neutralized" | "unclassified">).map((name) => [name, pathsOfClass(files, name)]));
    const out = { ...report, ...(Object.keys(paths).length > 0 ? { paths } : {}) };
    if (!report.ok) {
      return finishWith(1, "stderr", JSON.stringify({ error: `${report.unclassified.length} paths are unclassified in engine-manifest.yaml`, details: out }, null, 2) + "\n");
    }
    return finishWith(0, "stdout", JSON.stringify(out, null, 2) + "\n");
  } catch (error) {
    fail((error as Error).message);
  }
}

/** Scan a tree for personal identifiers and secrets; read-only. Exit 1 on any finding. */
async function cmdScanPersonal(data: unknown): Promise<void> {
  const input = onlyFields(data, "scan-personal", ["root", "engineOnly", "format"]);
  const { rootDir, root } = await productRoot(input, "scan-personal");
  if (input.engineOnly !== undefined && typeof input.engineOnly !== "boolean") fail("Invalid scan-personal input: engineOnly must be true or false");
  if (input.format !== undefined && input.format !== "json" && input.format !== "text") fail("Invalid scan-personal input: format must be json or text");
  const { loadDenyList, scanTree } = await import("./product/scan.js");
  try {
    const denyList = await loadDenyList(rootDir);
    let files: string[] | undefined;
    if (input.engineOnly === true) {
      const { loadManifest } = await import("./product/manifest.js");
      const { classifyTree, pathsOfClass } = await import("./product/classify.js");
      const { files: classified } = await classifyTree(root, await loadManifest(rootDir));
      files = pathsOfClass(classified, "engine");
    }
    const report = await scanTree({ root, denyList, ...(files ? { files } : {}) });
    if (input.format === "text") {
      const lines = report.findings.map((finding) => `${finding.file}:${finding.line}  ${finding.pattern}\n`);
      return finishWith(report.ok ? 0 : 1, "stdout", `${lines.join("")}${report.summary}\n`);
    }
    if (!report.ok) return finishWith(1, "stderr", JSON.stringify({ error: report.summary, details: report }, null, 2) + "\n");
    return finishWith(0, "stdout", JSON.stringify(report, null, 2) + "\n");
  } catch (error) {
    fail((error as Error).message);
  }
}

/**
 * Build the product tree from this repository. A dry run (the default) prints the plan and writes
 * nothing; a real run writes the tree, then scans it and fails on any finding. Never runs git.
 */
async function cmdExportProduct(data: unknown): Promise<void> {
  const input = onlyFields(data, "export-product", ["target", "dryRun", "overwrite"]);
  if (typeof input.target !== "string" || input.target.trim() === "") fail("Missing required: target (a directory for the product tree)");
  for (const flag of ["dryRun", "overwrite"] as const) {
    if (input[flag] !== undefined && typeof input[flag] !== "boolean") fail(`Invalid export-product input: ${flag} must be true or false`);
  }
  const { config } = await import("./config.js");
  const { loadDenyList } = await import("./product/scan.js");
  const { exportProduct, ExportError } = await import("./product/export.js");
  try {
    const denyList = await loadDenyList(config.rootDir);
    const dryRun = (input.dryRun as boolean | undefined) ?? true;
    const report = await exportProduct({
      sourceRoot: config.rootDir,
      target: input.target,
      dryRun,
      overwrite: (input.overwrite as boolean | undefined) ?? false,
      denyList,
    });
    // The plan is the point of a dry run; after a real export it is just the long list of what was written.
    const { plan, ...summary } = report;
    return finishWith(0, "stdout", JSON.stringify(dryRun ? report : summary, null, 2) + "\n");
  } catch (error) {
    if (error instanceof ExportError) {
      return finishWith(1, "stderr", JSON.stringify({ error: error.message, ...(error.findings.length > 0 ? { details: { findings: error.findings } } : {}) }, null, 2) + "\n");
    }
    fail((error as Error).message);
  }
}

/** Walk one archive by hand, a path read from the folder the command was started in, and end badly when a step is wrong. */
async function walkOneArchive({ walk, keep, ...others }: Record<string, unknown>): Promise<void> {
  if (typeof walk !== "string" || walk.trim() === "") fail("Invalid release-build input: walk must be the path of an archive");
  if (keep !== undefined && typeof keep !== "boolean") fail("Invalid release-build input: keep must be true or false");
  if (Object.keys(others).length > 0) fail(`Invalid release-build input: walk stands alone or with keep, and not with ${Object.keys(others).join(", ")}`);
  const { resolve } = await import("node:path");
  const { walkArchive } = await import("./release/walk.js");
  try {
    const report = await walkArchive({ archivePath: resolve(walk), keep });
    if (report.wrong.length > 0) fail(`The walk went wrong at ${report.wrong.length === 1 ? "one step" : `${report.wrong.length} steps`}: ${report.wrong.join(", ")}`, report);
    succeed(report);
  } catch (error) {
    fail((error as Error).message);
  }
}

/**
 * Build the release archive from a product tree into a target folder outside it. A dry run by default.
 * The deny list is the one of this instance; the tree is a path relative to the root. Reads git and
 * never writes it: no tag, no commit, no push, no upload.
 */
async function cmdReleaseBuild(data: unknown): Promise<void> {
  const input = onlyFields(data, "release-build", ["tree", "target", "dryRun", "trial", "workDir", "walk", "keep"]);
  if (input.walk !== undefined || input.keep !== undefined) return walkOneArchive(input);
  if (typeof input.target !== "string" || input.target.trim() === "") fail("Missing required: target (a folder outside the tree for the archive and its checksum file)");
  for (const field of ["tree", "workDir"]) {
    if (input[field] !== undefined && typeof input[field] !== "string") fail(`Invalid release-build input: ${field} must be a string`);
  }
  for (const flag of ["dryRun", "trial"] as const) {
    if (input[flag] !== undefined && typeof input[flag] !== "boolean") fail(`Invalid release-build input: ${flag} must be true or false`);
  }
  const { config } = await import("./config.js");
  const { relative, resolve, sep } = await import("node:path");
  const { loadDenyList } = await import("./product/scan.js");
  const { releaseBuild, ReleaseBuildError } = await import("./release/build.js");
  const tree = resolve(config.rootDir, (input.tree as string | undefined) ?? ".");
  // The project is the first folder of the tree's place under the codebases; any other tree has no project.
  const projectOfTree = async (): Promise<string | null> => {
    const [project] = relative(config.codebasesDir, tree).split(sep);
    const { findProject } = await import("./workspaces/resolve.js");
    return project === "" || project === ".." || findProject(config.instance, project) === null ? null : project;
  };
  const waitingLooks = async () => {
    const project = await projectOfTree();
    return project === null ? [] : (await import("./tasks/waiting.js")).waitingPlans(project);
  };
  const lastReview = async () => {
    const project = await projectOfTree();
    if (project === null) return null;
    const { lastReview: read } = handedIn(hasPart);
    if (read === undefined) return { notLookedAt: partNotUsed("review") };
    const last = await read(config.rootDir, project);
    // A review of another repository of the project says nothing of this tree.
    if (last === null || resolve(config.codebasesDir, last.record.repository) !== tree) return null;
    const { record } = last;
    return { at: record.at, model: record.model, outcome: record.outcome, findings: record.findings.length, proven: record.findings.filter((finding) => finding.certainty === "proven").length, shown: record.findings.filter((finding) => finding.certainty === "shown").length, state: record.state };
  };
  try {
    succeed(
      await releaseBuild({
        tree,
        lastReview,
        waitingLooks,
        target: resolve(config.rootDir, input.target),
        dryRun: (input.dryRun as boolean | undefined) ?? true,
        trial: (input.trial as boolean | undefined) ?? false,
        denyList: await loadDenyList(config.rootDir),
        ...(input.workDir === undefined ? {} : { workDir: resolve(config.rootDir, input.workDir as string) }),
        cliPath: fileURLToPath(import.meta.url),
      }),
    );
  } catch (error) {
    if (error instanceof ReleaseBuildError) fail(error.message, { step: error.step, details: error.details });
    fail((error as Error).message);
  }
}

/**
 * The loaded config for the workspace commands. An invalid instance.yaml makes the config throw while
 * it loads; these commands are the ones a person runs to find out why, so the refusal is theirs to read.
 */
async function workspaceConfig(): Promise<typeof import("./config.js").config> {
  try {
    return (await import("./config.js")).config;
  } catch (error) {
    const { InstanceError } = await import("./workspaces/instance.js");
    if (error instanceof InstanceError) fail(error.message, { issues: error.issues });
    throw error;
  }
}

/** Refusals of the workspace commands are named by their reason, which the error starts with. */
async function refuseOrFail(error: unknown): Promise<never> {
  const { WorkspaceRefusal } = await import("./workspaces/mount.js");
  if (error instanceof WorkspaceRefusal) fail(error.message, { refusal: error.refusal });
  return fail((error as Error).message);
}

/**
 * A workspace that comes or goes changes the rules always present, so the sheet is made again and the
 * answer says how many of its lines came or went. A sheet that cannot be written is said and undoes nothing.
 */
async function withSheet<Answer extends object>(answer: Answer, rootDir: string, engineDir: string): Promise<Answer & { sheet: Record<string, unknown> }> {
  const { checkSheet, SHEET_FILE } = await import("./rules/sheet.js");
  const check = checkSheet({ rootDir, engineDir }, { refresh: true });
  const came = check.added.length;
  const went = check.removed.length;
  const rules = (count: number): string => `${count} ${count === 1 ? "rule" : "rules"}`;
  const said =
    check.fault !== undefined
      ? `${check.fault}; ${rules(came)} would have come and ${rules(went)} gone.`
      : check.state === "current"
        ? `${SHEET_FILE} stays as it was: no rule always present came or went.`
        : `${SHEET_FILE} was made again: ${rules(came)} came and ${rules(went)} went.`;
  return { ...answer, sheet: { file: SHEET_FILE, came, went, changed: check.changed.length, ...(check.fault === undefined ? {} : { fault: check.fault }), said } };
}

/** Take a workspace out of instance.yaml and remove the wrappers of its skills; its folder is left as it is. */
async function cmdWorkspaceUnmount(data: unknown): Promise<void> {
  const input = onlyFields(data, "workspace-unmount", ["name", "default"]);
  if (typeof input.name !== "string") fail("Missing required: name");
  if (input.default !== undefined && typeof input.default !== "string") fail("Invalid workspace-unmount input: default must be a string");
  const config = await workspaceConfig();
  const { unmountWorkspace } = await import("./workspaces/mount.js");
  try {
    succeed(await withSheet(await unmountWorkspace(config.rootDir, { name: input.name, ...(input.default === undefined ? {} : { default: input.default as string }) }, { domain: config.domain, engineDir: config.engineDir }), config.rootDir, config.engineDir));
  } catch (error) {
    await refuseOrFail(error);
  }
}

/** Move a project's folder to another workspace; a dry run unless apply is true. */
async function cmdProjectMove(data: unknown): Promise<void> {
  const input = onlyFields(data, "project-move", ["project", "to", "apply"]);
  if (typeof input.project !== "string" || typeof input.to !== "string") fail("Missing required: project, to (a mounted workspace)");
  if (input.apply !== undefined && typeof input.apply !== "boolean") fail("Invalid project-move input: apply must be true or false");
  const config = await workspaceConfig();
  const { moveProject } = await import("./workspaces/move-project.js");
  try {
    succeed(await moveProject(config.rootDir, { project: input.project, to: input.to, apply: (input.apply as boolean | undefined) ?? false }, { domain: config.domain }));
  } catch (error) {
    await refuseOrFail(error);
  }
}

/** Mount an existing workspace folder again and write the wrappers of its skills. */
async function cmdWorkspaceMount(data: unknown): Promise<void> {
  const input = onlyFields(data, "workspace-mount", ["path", "default"]);
  if (typeof input.path !== "string") fail("Missing required: path");
  if (input.default !== undefined && typeof input.default !== "boolean") fail("Invalid workspace-mount input: default must be a boolean");
  const config = await workspaceConfig();
  const { mountWorkspace } = await import("./workspaces/mount.js");
  try {
    succeed(await withSheet(await mountWorkspace(config.rootDir, { path: input.path, ...(input.default === undefined ? {} : { default: input.default as boolean }) }, { domain: config.domain, engineDir: config.engineDir }), config.rootDir, config.engineDir));
  } catch (error) {
    await refuseOrFail(error);
  }
}

/**
 * Create a workspace: the skeleton, its workspace.yaml and its entry in instance.yaml (created when
 * absent, with this workspace as the default). Prints the git init command and runs no git.
 */
async function cmdWorkspaceInit(data: unknown): Promise<void> {
  const input = onlyFields(data, "workspace-init", ["name", "sphere", "boundary", "path", "description"]);
  if (typeof input.name !== "string" || typeof input.sphere !== "string" || typeof input.boundary !== "string") {
    fail("Missing required: name, sphere, boundary (never-leaves or may-sync)");
  }
  for (const field of ["path", "description"]) {
    if (input[field] !== undefined && typeof input[field] !== "string") fail(`Invalid workspace-init input: ${field} must be a string`);
  }
  const config = await workspaceConfig();
  const { initWorkspace } = await import("./workspaces/init.js");
  const { freshEngineState } = await import("./upgrade/run.js");
  try {
    const made = await initWorkspace(
      config.rootDir,
      {
        name: input.name,
        sphere: input.sphere,
        boundary: input.boundary as import("./workspaces/instance.js").Boundary,
        ...(input.path === undefined ? {} : { path: input.path as string }),
        ...(input.description === undefined ? {} : { description: input.description as string }),
      },
      { domain: config.domain, engine: freshEngineState(packageVersion()) },
    );
    succeed(await withSheet(made, config.rootDir, config.engineDir));
  } catch (error) {
    fail((error as Error).message);
  }
}

/**
 * Make the folder two levels above this command's engine folder an install, with a first workspace.
 * It reads no configuration: before it runs there is no instance, and the engine folder is found from
 * where the command sits. Prints the git command for the folder and runs no git.
 */
async function cmdInstallInit(data: unknown): Promise<void> {
  const input = onlyFields(data, "install-init", ["name", "sphere", "boundary", "description"]);
  if (typeof input.name !== "string" || typeof input.boundary !== "string") fail("Missing required: name, boundary (never-leaves or may-sync)");
  for (const field of ["sphere", "description"]) {
    if (input[field] !== undefined && typeof input[field] !== "string") fail(`Invalid install-init input: ${field} must be a string`);
  }
  const { installInit } = await import("./workspaces/install-init.js");
  const engineDir = commandEngineDir(fileURLToPath(import.meta.url));
  try {
    succeed(
      await installInit(engineDir, {
        name: input.name,
        sphere: typeof input.sphere === "string" ? input.sphere : input.name,
        boundary: input.boundary as import("./workspaces/instance.js").Boundary,
        ...(input.description === undefined ? {} : { description: input.description as string }),
      }),
    );
  } catch (error) {
    fail((error as Error).message);
  }
}

/**
 * Turn the old instance into an install in the folder that holds this engine. It reads no
 * configuration: before it runs there is no instance, and the engine folder is found from where the
 * command sits. The default is a dry run; the old root is only ever read.
 */
async function cmdMigrateInstance(data: unknown): Promise<void> {
  const input = onlyFields(data, "migrate-instance", ["from", "dryRun", "check", "placements", "report", "livedAt", "keepName"]);
  if (typeof input.from !== "string" || input.from.trim() === "") fail("Missing required: from (the old root)");
  for (const flag of ["dryRun", "check", "keepName"]) {
    if (input[flag] !== undefined && typeof input[flag] !== "boolean") fail(`Invalid migrate-instance input: ${flag} must be true or false`);
  }
  if (input.report !== undefined && typeof input.report !== "string") fail("Invalid migrate-instance input: report must be a string");
  const { dirname, isAbsolute, resolve } = await import("node:path");
  if (input.livedAt !== undefined && (typeof input.livedAt !== "string" || !isAbsolute(input.livedAt))) fail("Invalid migrate-instance input: livedAt must be an absolute path");
  const engineDir = commandEngineDir(fileURLToPath(import.meta.url));
  const { assertReportOutside, fullReport, planMigration, reportNote, summarizePlan } = await import("./instance-migration/plan.js");
  try {
    const oldRoot = resolve(input.from);
    const folders = { ...(input.livedAt === undefined ? {} : { livedAt: input.livedAt as string }), ...(input.keepName === undefined ? {} : { keepName: input.keepName as boolean }) };
    const reportFile = typeof input.report === "string" ? assertReportOutside(oldRoot, input.report) : undefined;
    const note = reportFile === undefined ? undefined : reportNote(dirname(dirname(engineDir)), reportFile);
    const noted = note === undefined ? {} : { reportNote: note };
    const writeReport = async (path: string, content: unknown): Promise<void> => {
      const { mkdir, writeFile } = await import("node:fs/promises");
      await mkdir(dirname(path), { recursive: true });
      writePlain(path, `${JSON.stringify(content, null, 2)}\n`);
    };
    if (input.check === true) {
      if (input.dryRun === false) fail("Invalid migrate-instance input: check only reads, so it cannot be combined with dryRun false");
      const { checkMigration, summarizeCheck } = await import("./instance-migration/check.js");
      const checked = await checkMigration({ oldRoot, engineDir, placements: input.placements, ...folders });
      if (reportFile !== undefined) await writeReport(reportFile, checked);
      if (checked.ok) succeed({ check: true, ...noted, ...summarizeCheck(checked) });
      fail("The new install does not hold everything of the old root.", { check: true, ...noted, ...summarizeCheck(checked), losses: checked.losses });
    }
    const plan = await planMigration({ oldRoot, engineDir, placements: input.placements, ...folders });
    if (reportFile !== undefined) await writeReport(reportFile, fullReport(plan));
    if (input.dryRun !== false) succeed({ dryRun: true, ...(reportFile === undefined ? {} : { report: reportFile }), ...noted, ...summarizePlan(plan) });
    const { runMigration, summarizeCheck } = await import("./instance-migration/check.js");
    const { switchGuide } = await import("./instance-migration/switch.js");
    const run = await runMigration(plan, { progress: (message) => console.error(message) });
    const answer = { dryRun: false, ...(reportFile === undefined ? {} : { report: reportFile }), ...noted, ...summarizePlan(plan), applied: run.applied, fingerprint: run.fingerprint, check: summarizeCheck(run.check), losses: run.check.losses, switch: switchGuide(plan) };
    if (!run.fingerprint.equal) fail("The old root changed while the migration ran.", answer);
    if (!run.check.ok) fail("The new install does not hold everything of the old root.", answer);
    succeed(answer);
  } catch (error) {
    fail((error as Error).message, (error as { unclassified?: string[] }).unclassified);
  }
}

/** Declare and install the packages of a workspace's tools; a dry run unless dryRun is false. */
async function cmdToolsInstall(data: unknown): Promise<void> {
  const input = onlyFields(data, "tools-install", ["workspace", "add", "dryRun"]);
  if (input.workspace !== undefined && (typeof input.workspace !== "string" || input.workspace === "")) fail("Invalid tools-install input: workspace must be a non-empty string");
  if (input.add !== undefined && (!Array.isArray(input.add) || input.add.some((name) => typeof name !== "string"))) fail("Invalid tools-install input: add must be an array of strings");
  if (input.dryRun !== undefined && typeof input.dryRun !== "boolean") fail("Invalid tools-install input: dryRun must be a boolean");
  const config = await workspaceConfig();
  const { applyToolPackages, planToolPackages, ToolPackagesError } = await import("./workspaces/tool-packages.js");
  const request = { ...(input.workspace === undefined ? {} : { workspace: input.workspace as string }), ...(input.add === undefined ? {} : { add: input.add as string[] }) };
  try {
    succeed(input.dryRun === false ? await applyToolPackages(config.instance, request) : planToolPackages(config.instance, request));
  } catch (error) {
    fail((error as Error).message, error instanceof ToolPackagesError ? error.details : undefined);
  }
}

/** Whether a browser will start in a workspace and what makes it ready; reads only. */
async function cmdBrowserCheck(data: unknown): Promise<void> {
  const input = onlyFields(data, "browser-check", ["workspace"]);
  if (input.workspace !== undefined && (typeof input.workspace !== "string" || input.workspace === "")) fail("Invalid browser-check input: workspace must be a non-empty string");
  const config = await workspaceConfig();
  const { checkBrowser } = await import("./workspaces/browser-capability.js");
  try {
    succeed(checkBrowser(config.instance, input.workspace === undefined ? {} : { workspace: input.workspace as string }));
  } catch (error) {
    fail((error as Error).message);
  }
}

/** Fetch the browser builds of the workspace's copy of the driver; a dry run unless dryRun is false. */
async function cmdBrowserInstall(data: unknown): Promise<void> {
  const input = onlyFields(data, "browser-install", ["workspace", "dryRun"]);
  if (input.workspace !== undefined && (typeof input.workspace !== "string" || input.workspace === "")) fail("Invalid browser-install input: workspace must be a non-empty string");
  if (input.dryRun !== undefined && typeof input.dryRun !== "boolean") fail("Invalid browser-install input: dryRun must be a boolean");
  const config = await workspaceConfig();
  const { applyBrowserInstall, planBrowserInstall } = await import("./workspaces/browser-capability.js");
  const request = input.workspace === undefined ? {} : { workspace: input.workspace as string };
  try {
    succeed(input.dryRun === false ? applyBrowserInstall(config.instance, request) : planBrowserInstall(config.instance, request));
  } catch (error) {
    fail((error as Error).message);
  }
}

/** The mounted workspaces with boundary, sphere and project counts, the mode and the engine in use; read-only. */
async function cmdWorkspaces(data: unknown): Promise<void> {
  onlyFields(data, "workspaces", []);
  const config = await workspaceConfig();
  const { workspacesReport } = await import("./workspaces/commands.js");
  try {
    succeed(workspacesReport(config.instance, config.engineDir));
  } catch (error) {
    fail((error as Error).message);
  }
}

/**
 * Compare an engine folder with its release record; read-only. The folder checked is the one the command sits in when it lies in the
 * root's engine folder, so a later version can be checked before the upgrade, and the folder in use otherwise. Exit 1 when it differs.
 */
async function cmdEngineVerify(data: unknown): Promise<void> {
  onlyFields(data, "engine-verify", []);
  const config = await workspaceConfig();
  const { compareFolder, readRecord } = await import("./release/record.js");
  try {
    const own = commandEngine(fileURLToPath(import.meta.url), config.rootDir);
    const engineDir = own.inRootEngineFolder ? own.engineDir : config.engineDir;
    const recorded = config.engineDir === config.rootDir ? undefined : config.instance.engine?.version;
    const where = { engineDir, inUse: engineDir === config.engineDir, ...(recorded === undefined ? {} : { recorded }) };
    const record = readRecord(engineDir);
    if (record === null) {
      succeed({ ...where, compared: false, message: "The engine folder has no release record, so there is nothing to compare with." });
    }
    const comparison = compareFolder(engineDir, record);
    const equal = comparison.missing.length + comparison.changed.length + comparison.added.length === 0;
    const report = { ...where, compared: true, version: record.version, commit: record.commit, equal, ...comparison };
    if (equal) succeed(report);
    fail("The engine folder differs from its release record.", report);
  } catch (error) {
    fail((error as Error).message);
  }
}

/** What the instance is made of, per kind, and what still waits in an old location; read-only. */
async function cmdLayers(data: unknown): Promise<void> {
  const input = onlyFields(data, "layers", ["kind", "items"]);
  if (input.kind !== undefined && typeof input.kind !== "string") fail("Invalid layers input: kind must be a string");
  if (input.items !== undefined && typeof input.items !== "boolean") fail("Invalid layers input: items must be true or false");
  const { config } = await import("./config.js");
  const { layersReport } = await import("./workspaces/layers-report.js");
  try {
    succeed(
      await layersReport({
        instance: config.instance,
        engineDir: engineDirForReading(config),
        domain: config.domain,
        ...(input.kind === undefined ? {} : { kind: input.kind }),
        ...(input.items === undefined ? {} : { items: input.items }),
      }),
    );
  } catch (error) {
    fail((error as Error).message);
  }
}

/** A project's folder and workspace; read-only. A name two workspaces hold is refused, never resolved. */
async function cmdWhere(data: unknown): Promise<void> {
  const input = onlyFields(data, "where", ["project"]);
  const config = await workspaceConfig();
  const { whereReport } = await import("./workspaces/commands.js");
  try {
    succeed(whereReport(config.instance, input.project));
  } catch (error) {
    fail((error as Error).message);
  }
}

/**
 * Scan a may-sync workspace for work data: project names of never-leaves workspaces and the
 * instance's deny-list patterns. Read-only; prints file, line and pattern name, never the matched
 * text; exits 1 on any finding. The gate any sync to another machine must pass.
 */
async function cmdBoundaryCheck(data: unknown): Promise<void> {
  const input = onlyFields(data, "boundary-check", ["workspace", "format"]);
  if (typeof input.workspace !== "string" || input.workspace === "") fail("Missing required: workspace");
  if (input.format !== undefined && input.format !== "json" && input.format !== "text") fail("Invalid boundary-check input: format must be json or text");
  const config = await workspaceConfig();
  const { checkBoundary } = await import("./workspaces/boundary.js");
  try {
    const report = await checkBoundary(config.instance, input.workspace);
    if (input.format === "text") {
      const lines = report.findings.map((finding) => `${finding.file}:${finding.line}  ${finding.pattern}\n`);
      const notes = report.notes.map((note) => `${note}\n`);
      return finishWith(report.ok ? 0 : 1, "stdout", `${lines.join("")}${notes.join("")}${report.summary}\n`);
    }
    if (!report.ok) return finishWith(1, "stderr", JSON.stringify({ error: report.summary, details: report }, null, 2) + "\n");
    return finishWith(0, "stdout", JSON.stringify(report, null, 2) + "\n");
  } catch (error) {
    fail((error as Error).message);
  }
}

/** What an applied upgrade of an install writes at the root, read from the new engine folder rather than the one in use. */
async function rootFilesOf(config: { instance: import("./workspaces/instance.js").LoadedInstance; rootDir: string }, engineDir: string): Promise<import("./upgrade/run.js").RootFiles> {
  const { relative } = await import("node:path");
  const { SUPPORTED_TOOLS } = await import("./self-improving/init-files.js");
  const { HOST_SETTINGS_FILE, generateHostSettings, settingsNotes } = await import("./self-improving/host-settings.js");
  const { SKILLS_WRAPPER_HOME, GEMINI_COMMANDS_HOME, CURSOR_COMMANDS_HOME } = await import("./self-improving/skill-wrappers.js");
  const { LAUNCHER_FILE } = await import("./self-improving/launcher.js");
  const { layPointersInCodebases, refusedLines } = await import("./rules/reach.js");
  const fromRoot = (paths: string[]): string[] => paths.map((path) => relative(config.rootDir, path));
  const pointers = layPointersInCodebases(config.rootDir, { dryRun: true });
  return {
    kinds: [
      `the init files (${SUPPORTED_TOOLS.map((tool) => tool.outputFile).join(", ")}) and the launcher ${LAUNCHER_FILE}`,
      `the host settings (${HOST_SETTINGS_FILE})`,
      ...settingsNotes(await generateHostSettings(config.rootDir, engineDir, { dryRun: true })),
      `the command wrappers of each host (${[SKILLS_WRAPPER_HOME, GEMINI_COMMANDS_HOME, CURSOR_COMMANDS_HOME].join(", ")})`,
      ...(pointers.folders.length === 0 ? [] : [`the way to the rules in each codebase (${pointers.folders.join(", ")})`]),
      ...refusedLines(pointers),
    ],
    files: [...SUPPORTED_TOOLS.map((tool) => tool.outputFile), HOST_SETTINGS_FILE],
    write: async () => {
      const initFiles = await writeInitFiles(config.rootDir, engineDir);
      const wrappers = await writeWrappers(config.instance, config.rootDir, engineDir);
      const settings = initFiles.hostSettings;
      return {
        written: [...fromRoot(initFiles.written), ...(settings.written ? fromRoot([settings.file]) : []), ...initFiles.pointers.changed, ...fromRoot(wrappers.written)],
        removedWrappers: fromRoot(wrappers.removed),
        needsOperator: [
          ...(settings.waitingForMigration === undefined
            ? []
            : [`${HOST_SETTINGS_FILE} holds entries of your own, so it was left as it is and still names the old engine folder: ${settings.waitingForMigration.join("; ")}`]),
          ...initFiles.notes,
        ],
      };
    },
  };
}

/**
 * Bring the instance up to the working tree's engine version. A dry run (the default) reports what is
 * pending and writes nothing; dryRun false applies the migrations and records the version. Never runs
 * git: the report carries the checkpoint command and the commit message for you.
 */
async function cmdUpgrade(data: unknown): Promise<void> {
  const input = onlyFields(data, "upgrade", ["dryRun"]);
  if (input.dryRun !== undefined && typeof input.dryRun !== "boolean") fail("Invalid upgrade input: dryRun must be true or false");
  const config = await workspaceConfig();
  const { upgrade } = await import("./upgrade/run.js");
  try {
    const installed = config.engineDir !== config.rootDir;
    const command = commandEngine(fileURLToPath(import.meta.url), config.rootDir);
    const report = await upgrade({
      rootDir: config.rootDir,
      engineDir: config.engineDir,
      ...(installed ? { command, rootFiles: await rootFilesOf(config, command.engineDir) } : {}),
      domain: config.domain,
      engineVersion: packageVersion(),
      dryRun: (input.dryRun as boolean | undefined) ?? true,
      sandboxStatus: handedIn(hasPart).sandboxStatus,
      service: ((ask) => ask && ((engineDir: string) => ask(config.rootDir, engineDir)))(handedIn(hasPart).service),
    });
    const failed = report.status === "refused" || report.status === "failed";
    if (failed) return finishWith(1, "stderr", JSON.stringify({ error: report.message, details: report }, null, 2) + "\n");
    return finishWith(0, "stdout", JSON.stringify(report, null, 2) + "\n");
  } catch (error) {
    fail((error as Error).message);
  }
}

/** The pointers in the workspaces' memory and top files that name another engine folder: shown by default, corrected on dryRun false. */
async function cmdEnginePaths(data: unknown): Promise<void> {
  const input = onlyFields(data, "engine-paths", ["dryRun", "leave"]);
  if (input.dryRun !== undefined && typeof input.dryRun !== "boolean") fail("Invalid engine-paths input: dryRun must be true or false");
  const leave = input.leave;
  if (leave !== undefined && (!Array.isArray(leave) || leave.some((file) => typeof file !== "string" || file === ""))) {
    fail("Invalid engine-paths input: leave must be a list of files from the root");
  }
  const config = await workspaceConfig();
  const { correctEnginePaths } = await import("./upgrade/engine-paths.js");
  try {
    succeed(
      await correctEnginePaths({
        rootDir: config.rootDir,
        domain: config.domain,
        installed: config.engineDir !== config.rootDir,
        dryRun: (input.dryRun as boolean | undefined) ?? true,
        ...(leave === undefined ? {} : { leave: leave as string[] }),
      }),
    );
  } catch (error) {
    fail((error as Error).message);
  }
}

/** Where this instance's engine files differ from the product version it last merged; read-only. */
async function cmdEngineDrift(data: unknown): Promise<void> {
  const input = onlyFields(data, "engine-drift", ["ref", "remote", "branch"]);
  for (const field of ["ref", "remote", "branch"]) {
    if (input[field] !== undefined && (typeof input[field] !== "string" || input[field] === "")) fail(`Invalid engine-drift input: ${field} must be a non-empty string`);
  }
  const { rootDir } = await productRoot({}, "engine-drift");
  const { loadManifest } = await import("./product/manifest.js");
  const { engineDrift } = await import("./product/drift.js");
  try {
    const report = await engineDrift({
      rootDir,
      manifest: await loadManifest(rootDir),
      ...(input.ref === undefined ? {} : { ref: input.ref as string }),
      ...(input.remote === undefined ? {} : { remote: input.remote as string }),
      ...(input.branch === undefined ? {} : { branch: input.branch as string }),
    });
    return finishWith(0, "stdout", JSON.stringify(report, null, 2) + "\n");
  } catch (error) {
    fail((error as Error).message);
  }
}

/** List the live night; read-only. */
async function cmdNightStatus(): Promise<void> {
  const { listLiveNights } = await import("./night/live.js");
  const { paths, now } = await nightFilesContext();
  succeed({ live: await listLiveNights(paths, now) });
}

/** Stop the live night. */
async function cmdNightStop(): Promise<void> {
  const { stopNight } = await import("./night/live.js");
  const { paths } = await nightFilesContext();
  succeed(await stopNight(paths));
}

/** Print a night's report from its records; read-only. */
async function cmdNightReport(data: unknown): Promise<void> {
  const { buildNightReport, latestNightDate, renderNightReportText } = await import("./night/report.js");
  const { paths } = await nightFilesContext();
  const request = (data ?? {}) as { date?: unknown; format?: unknown };
  if (request.format !== undefined && request.format !== "text" && request.format !== "json") fail("Invalid format: expected text or json");
  if (request.date !== undefined && (typeof request.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(request.date))) fail("Invalid date: expected YYYY-MM-DD");
  try {
    const date = (request.date as string | undefined) ?? (await latestNightDate(paths));
    if (date === undefined) fail("No night is recorded yet.");
    const report = await buildNightReport(paths, date);
    if (request.format === "json") succeed(report);
    process.stdout.write(renderNightReportText(report));
    process.exit(0);
  } catch (error) {
    fail((error as Error).message);
  }
}

/** Print the scheduler commands for the night; runs nothing. */
async function cmdNightShiftInstall(): Promise<void> {
  const { nightShiftInstall } = await import("./night/install.js");
  const { config } = await nightFilesContext();
  try {
    succeed(nightShiftInstall({ rootDir: config.rootDir, engineDir: config.engineDir, environment: process.env }));
  } catch (error) {
    fail((error as Error).message);
  }
}

async function cmdRecordFunnel(data: any): Promise<void> {
  const { event, proposalType, dedupKey, date } = data;
  if (!event || !proposalType || !dedupKey || !date) {
    fail("Missing required: event, proposalType, dedupKey, date (YYYY-MM-DD)");
  }

  const { openTelemetryDb, TELEMETRY_DB_PATH } = await import("./self-improving/telemetry.js");
  const { recordFunnel } = await import("./self-improving/funnel.js");
  const { config } = await import("./config.js");
  const { ensureDir } = await import("./utils/files.js");
  const { join, dirname } = await import("node:path");

  const dbPath = resolveAgainstRoot(config.rootDir, join, data.telemetryDb ?? TELEMETRY_DB_PATH);
  await ensureDir(dirname(dbPath));
  const db = openTelemetryDb(dbPath);
  try {
    recordFunnel(db, {
      event,
      proposalType,
      dedupKey,
      timestamp: data.timestamp ?? `${date}T00:00:00Z`,
      scope: data.scope,
      evidenceRef: data.evidenceRef,
    });
  } finally {
    db.close();
  }
  succeed({ recorded: event, dedupKey });
}

async function cmdUnblacklist(data: any): Promise<void> {
  const { dedupKey, date, approved } = data;
  if (!dedupKey || !date || approved !== true) {
    fail("Missing required: dedupKey, date (YYYY-MM-DD), approved:true (un-blacklist is confirm-before-persist)");
  }

  const { openTelemetryDb, TELEMETRY_DB_PATH } = await import("./self-improving/telemetry.js");
  const { recordUnblacklist } = await import("./self-improving/funnel.js");
  const { config } = await import("./config.js");
  const { ensureDir } = await import("./utils/files.js");
  const { join, dirname } = await import("node:path");

  const dbPath = resolveAgainstRoot(config.rootDir, join, data.telemetryDb ?? TELEMETRY_DB_PATH);
  await ensureDir(dirname(dbPath));
  const db = openTelemetryDb(dbPath);
  try {
    recordUnblacklist(db, dedupKey, data.timestamp ?? `${date}T00:00:00Z`);
  } finally {
    db.close();
  }
  succeed({ unblacklisted: dedupKey });
}

async function cmdRecordUse(data: any): Promise<void> {
  const { target, date } = data;
  if (!target || !date) fail("Missing required: target (path), date (YYYY-MM-DD)");

  const { recordUsage } = await import("./self-improving/usage.js");
  const { openTelemetryDb, TELEMETRY_DB_PATH } = await import("./self-improving/telemetry.js");
  const { config } = await import("./config.js");
  const { fileExists, ensureDir } = await import("./utils/files.js");
  const { join, dirname } = await import("node:path");

  const targetPath = resolveAgainstRoot(config.rootDir, join, target);
  if (!(await fileExists(targetPath))) fail(`record-use target "${target}" not found`);

  const dbPath = resolveAgainstRoot(config.rootDir, join, data.telemetryDb ?? TELEMETRY_DB_PATH);
  await ensureDir(dirname(dbPath));
  const db = openTelemetryDb(dbPath);
  try {
    const result = await recordUsage(targetPath, {
      date,
      threshold: data.threshold,
      db,
      scope: data.scope,
    });
    succeed(result);
  } finally {
    db.close();
  }
}

async function cmdPromote(data: any): Promise<void> {
  const { target, date, approved } = data;
  if (!target || !date || approved !== true) {
    fail("Missing required: target (path), date (YYYY-MM-DD), approved:true (operator confirmation)");
  }

  const { keepEstablished } = await import("./rules/keep.js");
  const { refuseWholeInput } = await import("./rules/asked.js");
  const { config } = await import("./config.js");
  try {
    refuseWholeInput("promote", "established", config.rootDir);
    succeed(await keepEstablished({ target, date, scope: data.scope }, config, data.telemetryDb));
  } catch (error: any) {
    fail(error?.message ?? String(error));
  }
}

/** The text to hand to a subagent, printed as it stands. */
async function cmdBrief(data: any): Promise<void> {
  const { config } = await import("./config.js");
  const { briefFor } = await import("./brief/brief.js");
  try {
    console.log(await briefFor(data ?? {}, briefPlaces(config)));
  } catch (error) {
    fail((error as Error).message);
  }
}

async function cmdFind(data: any): Promise<void> {
  console.log(JSON.stringify(await readOnly("find", data)));
}

async function cmdSkillsMap(data: any): Promise<void> {
  const { config } = await import("./config.js");
  const { join } = await import("node:path");
  const { INSTANCE_SKILLS_MAP, syncInstanceSkillsMap, syncSkillsMap, skillsMapPath } = await import("./self-improving/skills-map.js");
  const { playbooksHome } = await import("./self-improving/paths.js");
  const { assertNotInEngine, resolveNamedItems } = await import("./workspaces/layers.js");

  let map: string;
  let entries: Array<import("./self-improving/skills-map.js").SkillEntry & { layer?: string; replaces?: string[] }>;
  let clashes: import("./workspaces/layers.js").LayerClash[] = [];
  if (data.skillsDir !== undefined || config.instance.mode === "legacy") {
    const skillsDir = data.skillsDir === undefined ? playbooksHome(config.engineDir) : resolveAgainstRoot(config.rootDir, join, data.skillsDir);
    try {
      assertNotInEngine(config.instance, config.engineDir, skillsDir, "rebuilding a skills map inside it");
    } catch (error) {
      fail((error as Error).message);
    }
    entries = await syncSkillsMap(skillsDir);
    map = skillsMapPath(skillsDir);
  } else {
    const resolved = resolveNamedItems(config.instance, config.engineDir, "skills");
    entries = await syncInstanceSkillsMap(config.rootDir, resolved);
    clashes = resolved.clashes;
    map = join(config.rootDir, INSTANCE_SKILLS_MAP);
    // The engine's own index sits beside its playbooks, so it is rebuilt only where the engine is the root.
    if (config.engineDir === config.rootDir) await syncSkillsMap(playbooksHome(config.engineDir));
  }
  // The entries themselves, not just the count: the map is the one authoritative index of what each
  // skill declares, and an index whose contents are only readable by opening the file it wrote is not
  // reachable from a script, a session, or the routing gate.
  succeed({
    skills: entries.length,
    map,
    entries: entries.map((entry) => ({
      name: entry.name,
      dedupKey: entry.dedupKey,
      classification: entry.classification,
      reason: entry.classificationReason,
      modelTier: entry.modelTier,
      tierDeclared: entry.tierDeclared,
      ...(entry.layer === undefined ? {} : { layer: entry.layer }),
      ...(entry.replaces === undefined || entry.replaces.length === 0 ? {} : { replaces: entry.replaces }),
      ...(entry.refusals.length > 0 ? { refused: entry.refusals } : {}),
    })),
    ...(clashes.length > 0 ? { clashes } : {}),
  });
}

async function cmdFlagSimilar(data: any): Promise<void> {
  const { candidate } = data;
  if (!candidate || !candidate.name || !candidate.dedupKey) {
    fail("Missing required: candidate { name, description, dedupKey }");
  }

  const { config } = await import("./config.js");
  const { join } = await import("node:path");
  const { buildSkillsMap, tokenize } = await import("./self-improving/skills-map.js");
  const { flagSimilar } = await import("./self-improving/similarity.js");

  const existing =
    data.skillsDir === undefined
      ? (await instanceSkills(config)).entries
      : await buildSkillsMap(resolveAgainstRoot(config.rootDir, join, data.skillsDir));
  const candidateEntry = {
    name: candidate.name,
    dedupKey: candidate.dedupKey,
    description: candidate.description ?? "",
    keywords: tokenize(`${candidate.name} ${candidate.description ?? ""}`),
  };
  const matches = flagSimilar(candidateEntry, existing, { threshold: data.threshold });
  succeed({ matches });
}

async function cmdRetire(data: any): Promise<void> {
  const { target, date, approved } = data;
  if (!target || !date || approved !== true) {
    fail("Missing required: target (path to SKILL.md), date (YYYY-MM-DD), approved:true");
  }

  const { keepRetired } = await import("./rules/keep.js");
  const { refuseWholeInput } = await import("./rules/asked.js");
  const { config } = await import("./config.js");
  try {
    refuseWholeInput("retire", "retired-skill", config.rootDir);
    succeed(await keepRetired({ target, date, reason: data.reason, workspace: named(data.workspace), project: named(data.project) }, config));
  } catch (error: any) {
    fail(error?.message ?? String(error));
  }
}

/** The wrappers of every host for the skills the instance resolves, under the root; the upgrade of an install writes them through the same call. */
async function writeWrappers(instance: import("./workspaces/instance.js").LoadedInstance, rootDir: string, engineDir: string) {
  const { reconcileWrappers } = await import("./self-improving/skill-wrappers.js");
  const { resolveNamedItems } = await import("./workspaces/layers.js");

  const skills = resolveNamedItems(instance, engineDir, "skills");
  return { skills, ...(await reconcileWrappers(rootDir, engineDir, skills)) };
}

async function cmdSyncWrappers(_data: any): Promise<void> {
  const { config } = await import("./config.js");
  const { SKILLS_WRAPPER_HOME, GEMINI_COMMANDS_HOME, CURSOR_COMMANDS_HOME } = await import("./self-improving/skill-wrappers.js");

  const { skills, written, removed } = await writeWrappers(config.instance, config.rootDir, config.engineDir);
  const byTool = {
    claude: written.filter((path) => path.includes(SKILLS_WRAPPER_HOME)).length,
    gemini: written.filter((path) => path.includes(GEMINI_COMMANDS_HOME)).length,
    cursor: written.filter((path) => path.includes(CURSOR_COMMANDS_HOME)).length,
  };
  // A name two workspaces hold, made by hand or by a later mount, is reported on every sync, as settled once the operator has chosen.
  succeed({
    wrappers: written.length,
    byTool,
    written,
    removed,
    ...(skills.clashes.length > 0 ? { clashes: skills.clashes } : {}),
    ...(skills.staleSettled === undefined ? {} : { staleSettled: skills.staleSettled }),
  });
}

async function cmdSettleClash(data: any): Promise<void> {
  const { config } = await import("./config.js");
  const { settleClash } = await import("./workspaces/settle.js");
  try {
    succeed(settleClash(config.instance, engineDirForReading(config), data ?? {}));
  } catch (error) {
    fail((error as Error).message);
  }
}

/** The init files and the host settings under the root, read from the given engine folder; the upgrade of an install writes them through the same call. */
async function writeInitFiles(rootDir: string, engineDir: string) {
  const { generateInitFiles } = await import("./self-improving/init-files.js");
  const { generateHostSettings, settingsNotes } = await import("./self-improving/host-settings.js");

  const { sheetNotIgnored } = await import("./rules/sheet.js");
  const { layPointersInCodebases, refusedLines } = await import("./rules/reach.js");

  const written = await generateInitFiles(rootDir, engineDir);
  const hostSettings = await generateHostSettings(rootDir, engineDir);
  const notIgnored = sheetNotIgnored(rootDir);
  // After the settings, whose hooks they name.
  const pointers = layPointersInCodebases(rootDir);
  const notes = [...settingsNotes(hostSettings), ...(notIgnored === undefined ? [] : [notIgnored]), ...refusedLines(pointers)];
  return { files: written.length, written, hostSettings, pointers, notes };
}

async function cmdGenInitFiles(_data: any): Promise<void> {
  const { config } = await import("./config.js");
  const { notes, ...answer } = await writeInitFiles(config.rootDir, config.engineDir);
  succeed(notes.length > 0 ? { ...answer, notes } : answer);
}

async function cmdGenStats(_data: any): Promise<void> {
  const { config } = await import("./config.js");
  const { generateStats } = await import("./utils/stats.js");

  const result = await generateStats(config.rootDir);
  succeed(result);
}

// Append one validated, append-only correction event so a derived figure is
// adjusted at read time without ever editing the log. The log emitter is
// best-effort/non-fatal; the meta shape is validated first (raw log-activity is not).
async function cmdCorrect(data: any): Promise<void> {
  const { project } = data;
  if (!project) fail("Missing required: project");

  const { validateCorrection } = await import("./activity/corrections.js");
  const meta = { targetKind: data.targetKind, target: data.target, action: data.action, value: data.value, reason: data.reason };
  const reason = validateCorrection(meta);
  if (reason !== null) fail(`Invalid correction: ${reason}`);

  const { config } = await import("./config.js");
  const { logActivityEvent } = await import("./activity/emit.js");
  const result = await logActivityEvent(config.rootDir, {
    kind: "correction",
    project,
    milestone: data.milestone,
    task: data.task,
    ref: data.target,
    meta,
  });
  succeed(result);
}

// The setup command: inspect/advance the mandatory setup-gate state.
// Sub-actions via `action`: status (default), stamp {act}, complete, skip
// {approved, by, reason}. Grandfathering means an absent file reads as complete.
async function cmdSetup(data: any): Promise<void> {
  const { config } = await import("./config.js");
  const { join } = await import("node:path");
  const {
    stampAct, markComplete, recordSkip, SETUP_STATE_PATH,
  } = await import("./setup/state.js");
  const statePath = join(config.rootDir, SETUP_STATE_PATH);
  const action = data?.action ?? "status";
  const now = new Date().toISOString();

  if (action === "status") {
    const { setupStatus } = await import("./setup/status.js");
    succeed(await setupStatus(config.rootDir, process.env, handedIn(hasPart).sandboxStatus));
  } else if (action === "stamp") {
    if (!data?.act) fail("Missing required for stamp: act");
    succeed(await stampAct(statePath, String(data.act), now));
  } else if (action === "complete") {
    succeed(await markComplete(statePath, now));
  } else if (action === "skip") {
    if (data?.approved !== true) fail("setup skip needs approved:true (the expert escape hatch is approval-gated)");
    if (!data?.reason) fail("Missing required for skip: reason");
    succeed(await recordSkip(statePath, { by: String(data.by ?? "operator"), at: now, reason: String(data.reason) }));
  } else {
    fail(`Unknown setup action: "${action}". Use status | stamp | complete | skip.`);
  }
}

// Read-only: the per-milestone decision timeline + three clocks, derived live
// from the event log. Thin wiring over buildTimelineView; scoping mirrors
// the activity command, and correction events for the project are always kept.
async function cmdTimeline(data: any): Promise<void> {
  succeed(await readOnly("timeline", data));
}

// Long-running: starts the local companion server and stays alive (does NOT
// call succeed/exit). Localhost-only; distinct from the MCP stdio mode.
async function cmdServe(data: any): Promise<void> {
  const { SERVE_ENDS, endOfFault, endWithin } = await import("./host/ends.js");
  const endWith = (code: number, message: string): never => {
    console.error(JSON.stringify({ error: plainly(message) }, null, 2));
    process.exit(code);
  };
  // Without a terminal everything printed lands in a log, so no link and no code may be printed at all.
  const { hasPersonsTerminal } = await import("./host/devices-command.js");
  const hasTerminal = hasPersonsTerminal(process.platform, { stdin: process.stdin.isTTY === true, stdout: process.stdout.isTTY === true, stderr: process.stderr.isTTY === true }, process.env);
  const { DEFAULT_SERVE_PORT } = await import("./dashboard/server.js");
  const { startHost, endHost, releaseHostRecord } = await import("./host/instance.js");
  const { isWayShut } = await import("./host/devices.js");
  const { commandAt } = await import("./self-improving/paths.js");
  const { config } = await import("./config.js").catch((error: Error) => endWith(SERVE_ENDS.willNotPass, error.message));
  const port = typeof data?.port === "number" ? data.port : DEFAULT_SERVE_PORT;
  const { unreadableSettingsFile } = await import("./config-root.js");
  const unreadable = unreadableSettingsFile(config.rootDir);
  if (unreadable !== undefined) endWith(SERVE_ENDS.willNotPass, `The settings file ${unreadable} cannot be read as a JSON object, so none of its settings holds: mend it, then start again.`);
  if ("problem" in config.hostNetwork) endWith(SERVE_ENDS.willNotPass, config.hostNetwork.problem);
  if ("problem" in config.hostProgram) endWith(SERVE_ENDS.willNotPass, config.hostProgram.problem);
  if ("problem" in config.hostPerson) endWith(SERVE_ENDS.willNotPass, config.hostPerson.problem);
  const program = "setting" in config.hostProgram ? config.hostProgram.setting : undefined;
  const person = "name" in config.hostPerson ? config.hostPerson.name : undefined;
  const { core, pages } = handedIn(hasPart);
  const network = "setting" in config.hostNetwork ? config.hostNetwork.setting : undefined;
  const shutWithoutTerminal = `The way from the network is shut. With no terminal the host prints no link, so the host for this machine alone is started by hand, in a terminal: ${commandAt(config.rootDir)} serve. To open the way again, in your own terminal: ${commandAt(config.rootDir)} devices-code '{"reopen":true}'.`;
  if (!hasTerminal && network !== undefined && isWayShut(config.rootDir)) endWith(SERVE_ENDS.willNotPass, shutWithoutTerminal);
  // Said and never closed: whose folders they are is the person's to decide.
  const { openSentence, partsOfAPerson, whoElseCanRead } = await import("./host/openness.js");
  const sayOpenFolders = (): void => whoElseCanRead(partsOfAPerson(config.rootDir, config.workspaces ?? [])).forEach((found) => console.error(openSentence(found)));
  // An install that names its person shares its machine, and its pages for this machine ask nothing for reading.
  const sayOpenPages = (): void => {
    if (person !== undefined) console.error("Every account of this machine can read these pages at this address: nothing is asked for reading them.");
  };
  const sayLink = (port: number, link: string): void => {
    console.error(`companion server on http://127.0.0.1:${port} (localhost only), Ctrl-C to stop`);
    console.error("Open this link in your browser to let that browser change things here. It opens once, and it is printed only now:");
    console.error(link);
  };
  let stop = (_code?: number): void => {};
  let start: Awaited<ReturnType<typeof startHost>>;
  try {
    start = await startHost(config.rootDir, port, {
      currentVersion: packageVersion(),
      core,
      pages,
      runs: { install: { workspaces: config.workspaces }, atOnce: config.hostSessionsAtOnce, classes: config.hostSessionClasses },
      ...(network === undefined ? {} : { network }),
      ...(program === undefined ? {} : { program }),
      ...(person === undefined ? {} : { person }),
      looksForSignIn: true,
      hasTerminal,
      onShutFailed: (fault) => {
        console.error(`Every device is taken off. The way from the network is shut, and the host for this machine could not be started, so the host ends: ${(fault as Error).message}`);
        stop(endOfFault(fault));
      },
      onShut: (link) => {
        if (!hasTerminal) {
          console.error(`Every device is taken off. ${shutWithoutTerminal}`);
          stop();
          return;
        }
        console.error("The way from the network is shut and every device is taken off. The host goes on for this machine alone.");
        sayLink(Number(new URL(link).port), link);
        sayOpenPages();
      },
    });
  } catch (error) {
    return endWith(endOfFault(error), (error as Error).message);
  }
  if (!start.started) return endWith(SERVE_ENDS.willNotPass, start.sentence);
  const started = start;
  // An interrupt from the terminal too ends the runs first, so none outlives its host; a run that does not end does not hold the host.
  stop = (code: number = SERVE_ENDS.orderly): void => {
    void endWithin(() => endHost(config.rootDir, started)).then(() => {
      releaseHostRecord(config.rootDir);
      process.exit(code);
    });
  };
  process.once("SIGINT", () => stop());
  process.once("SIGTERM", () => stop());
  // Shut between the look above and the start: the link there is now is for a terminal alone.
  if (!hasTerminal && network !== undefined && start.link !== "") {
    await endWithin(() => endHost(config.rootDir, started));
    endWith(SERVE_ENDS.willNotPass, shutWithoutTerminal);
  }
  if (program !== undefined) {
    console.error(`companion server on ${start.record.address} (localhost only), run by a program: every address asks for the pass in ${program.passFile}, and no link is printed, Ctrl-C to stop`);
  } else if (network !== undefined && start.link === "") {
    const { readDevices } = await import("./host/devices.js");
    const read = readDevices(config.rootDir);
    const state = start.record.closed === undefined ? "companion server on" : "companion server, not listening yet, for";
    console.error(`${state} ${start.record.address}, for paired devices of the network and nothing unencrypted, Ctrl-C to stop`);
    if ("problem" in read) console.error(read.problem);
    else if (read.devices.length === 0) console.error(`To pair the first device, type in your own terminal: ${commandAt(config.rootDir)} devices-code`);
    else console.error(`${read.devices.length} paired ${read.devices.length === 1 ? "device" : "devices"}. A new one gets its code on the page of devices, or with: ${commandAt(config.rootDir)} devices-code`);
  } else {
    if (network !== undefined) console.error("The way from the network is shut, so the host is for this machine alone.");
    if (hasTerminal) sayLink(start.handle.port, start.link);
    else console.error(`companion server on ${start.record.address} (localhost only): with no terminal it prints no link, so its pages can be read here and its buttons need a start in a terminal, ${commandAt(config.rootDir)} serve.`);
    sayOpenPages();
  }
  sayOpenFolders();
  // Resolve never: the process stays up serving until interrupted.
  await new Promise<void>(() => {});
}

async function devicesContext() {
  const { config } = await import("./config.js");
  const { readHostRecord, isRunningHost } = await import("./host/instance.js");
  const closedBecause = (): string | undefined => {
    const record = readHostRecord(config.rootDir);
    return record !== undefined && isRunningHost(record, config.rootDir) ? record.closed : undefined;
  };
  const isRunByProgram = "problem" in config.hostProgram || config.hostProgram.setting !== undefined;
  return { rootDir: config.rootDir, network: config.hostNetwork, isRunByProgram, closedBecause };
}

/** The description of the host's service, on standard output so that it can be put into the service's file as it is. */
async function cmdHostService(): Promise<void> {
  const { describeService, ServiceError } = await import("./host/service.js");
  const { config } = await import("./config.js");
  try {
    const text = describeService({ rootDir: config.rootDir, engineDir: config.engineDir, environment: process.env });
    // A program reads and changes a host it runs with its pass, so there the network's setting is not missed.
    if ("problem" in config.hostProgram) console.error(config.hostProgram.problem);
    else if (config.hostProgram.setting === undefined && (!("setting" in config.hostNetwork) || config.hostNetwork.setting === undefined)) console.error("hostNetwork in config.json is not set: a service would then serve pages that can only be read, on this machine, so set it before the service is put in.");
    process.stdout.write(text);
  } catch (error) {
    if (error instanceof ServiceError) fail(error.message);
    throw error;
  }
}

/** The paired devices: named, taken off, and the way from the network shut. */
async function cmdDevices(data: unknown): Promise<void> {
  const { devicesCommand, DevicesCommandError } = await import("./host/devices-command.js");
  const context = await devicesContext();
  try {
    succeed(devicesCommand((data ?? {}) as Record<string, unknown>, context));
  } catch (error) {
    if (error instanceof DevicesCommandError) fail(error.message);
    throw error;
  }
}

/** The pairing code, shown only to a person in a terminal. */
async function cmdDevicesCode(data: unknown): Promise<void> {
  const { devicesCodeCommand, DevicesCommandError } = await import("./host/devices-command.js");
  const { readHostRecord, isRunningHost } = await import("./host/instance.js");
  const context = await devicesContext();
  try {
    succeed(
      devicesCodeCommand((data ?? {}) as Record<string, unknown>, {
        ...context,
        environment: process.env,
        terminal: { isTerminal: process.stdin.isTTY === true && process.stderr.isTTY === true, show: (text) => process.stderr.write(`${text}\n`) },
        isHostRunning: () => {
          const record = readHostRecord(context.rootDir);
          return record !== undefined && isRunningHost(record, context.rootDir);
        },
      }),
    );
  } catch (error) {
    if (error instanceof DevicesCommandError) fail(error.message);
    throw error;
  }
}

// Long-running: fronts an already-running dev server with the annotation proxy
// and stays alive (does NOT call succeed/exit). Localhost-only, like serve; the
// difference is that this one has someone else's app behind it and never
// modifies the project it is proxying.
async function cmdAnnotateProxy(data: any): Promise<void> {
  const { config } = await import("./config.js");

  // The short form: an alias the launch registry already knows the dev server and the project of.
  // Alias beside an explicit target or project is refused rather than reconciled — two answers to
  // one question is exactly the ambiguity the registry exists to remove.
  let target: unknown = data?.target;
  let projectArg: unknown = data?.project;
  if (data?.alias !== undefined) {
    if (target !== undefined || projectArg !== undefined) {
      fail("Give either alias or target + project, not both — the alias already names the dev server and the project.");
    }
    const { readLaunchRegistry, findLaunchRegistry, resolveAliasStart } = await import("./annotate/launch.js");
    try {
      const entries = await readLaunchRegistry(findLaunchRegistry(config.rootDir, config.domain));
      ({ target, project: projectArg } = resolveAliasStart(entries, data.alias));
    } catch (error) {
      fail((error as Error).message);
    }
  }
  if (!target) {
    fail(
      "Missing required: target — the dev server's origin, e.g. {\"target\":\"http://127.0.0.1:4200\",\"project\":\"my-app\"}; " +
        "or an alias from the launch registry, e.g. {\"alias\":\"my-app\"}",
    );
  }

  const { startProxy, DEFAULT_PROXY_PORT } = await import("./annotate/proxy.js");
  const { marksDir, todosPath } = await import("./annotate/store.js");
  const { resolveProject } = await import("./annotate/projects.js");

  // Refused rather than defaulted: the proxy cannot tell which project a dev server is serving, and
  // a mark stamped with a guess lands in someone else's todos.
  // Every mounted workspace's projects count as aliases; the marks go to the project's own workspace.
  const { projectsDirs } = await import("./workspaces/resolve.js");
  const { projectsDirFor } = await import("./utils/files.js");
  const project = await resolveProject(projectsDirs(config.instance), projectArg).catch((error: Error): never => fail(error.message));
  // The project's own workspace holds its todos; in legacy mode that is config.projectsDir.
  let todosFolder: string;
  try {
    todosFolder = projectsDirFor(project);
  } catch (error) {
    return fail((error as Error).message);
  }

  const handle = await startProxy({
    target: String(target),
    port: typeof data?.port === "number" ? data.port : DEFAULT_PROXY_PORT,
    marksDir: marksDir(config.rootDir),
    project,
    todosPath: todosPath(todosFolder, project),
  });

  // On stderr so a piped stdout stays JSON, and explicit about which URL to open:
  // the whole tool does nothing if the operator keeps browsing the dev server directly.
  console.error(
    `annotation proxy on http://127.0.0.1:${handle.port} → ${handle.target} (localhost only)\n` +
      `marks are stamped ${project} and pointed at from its todos\n` +
      `open http://127.0.0.1:${handle.port} rather than the dev server itself — Ctrl-C to stop`,
  );
  // Resolve never: the process stays up proxying until interrupted.
  await new Promise<void>(() => {});
}

// Read-only: prints the two commands that put a project's frontend behind the
// annotation proxy, and runs neither. Both are long-running processes that own a
// terminal and a port, so starting and stopping them stays the operator's.
async function cmdLaunchUi(data: any): Promise<void> {
  const { config } = await import("./config.js");
  const { DEFAULT_PROXY_PORT } = await import("./annotate/proxy.js");
  const { findLaunchRegistry, planLaunch, readLaunchRegistry } = await import("./annotate/launch.js");

  const registry = findLaunchRegistry(config.rootDir, config.domain);
  const proxyPort = typeof data?.proxyPort === "number" ? data.proxyPort : DEFAULT_PROXY_PORT;

  const plan = await readLaunchRegistry(registry)
    .then((entries) => planLaunch(entries, data?.alias, { rootDir: config.rootDir, registry, proxyPort }))
    .catch((error: Error): never => fail(error.message));

  succeed(plan);
}

// What the operator marked in the browser. Read-only unless asked to clear.
//
// It resolves the store's location itself: a channel that depends on remembering
// which directory marks land in is a channel that goes unused, and this arc has
// already shipped two commands nobody could find.
async function cmdMarks(data: any): Promise<void> {
  const { config } = await import("./config.js");
  const { marksDir, readMarks, clearMarks } = await import("./annotate/store.js");
  const { describeMark } = await import("./annotate/mark.js");

  const dir = marksDir(config.rootDir);
  const id = data?.id === undefined ? undefined : String(data.id);

  // Clearing is the store's only deletion path, and it is an operator action on purpose —
  // a mark that vanishes before the agent reads it is a silent failure.
  if (data?.clear === true) {
    const removed = await clearMarks(dir, id === undefined ? {} : { id });
    succeed({ dir, cleared: removed.length, removed });
  }

  const { marks, unreadable } = await readMarks(dir);
  const wanted = id === undefined ? marks : marks.filter((mark) => mark.id === id);

  succeed({
    dir,
    count: wanted.length,
    unreadable,
    // Each mark ships with its own prose rendering, so reading marks needs no second step and a
    // mark whose selector has gone stale is still legible.
    marks: wanted.map((mark) => ({ ...mark, description: describeMark(mark) })),
  });
}

// Read-only: renders project state into self-contained HTML under a gitignored,
// regenerable output dir. Never mutates project state (web companion, tier 1).
async function cmdGenDashboard(data: any): Promise<void> {
  const { config } = await import("./config.js");
  const { join } = await import("node:path");
  const { ensureDir, writeMarkdown } = await import("./utils/files.js");
  const { buildDashboardModel } = await import("./dashboard/model.js");
  const { renderDashboard } = await import("./dashboard/templates.js");

  const model = await buildDashboardModel(data?.project);
  const pages = renderDashboard(model);

  const outDir = join(config.rootDir, "assistant", "dashboard");
  await ensureDir(outDir);
  const written: string[] = [];
  for (const [name, html] of Object.entries(pages)) {
    const path = join(outDir, name);
    await writeMarkdown(path, html);
    written.push(path);
  }

  succeed({ outDir, projects: model.projects.length, pages: written.length, written });
}

/**
 * Best-effort: record gate findings as violation telemetry. Never throws — a
 * telemetry failure must not change the host command's result (mirrors how the
 * detect summary is appended to state-mutating commands).
 */
async function recordViolationsBestEffort(
  project: string,
  rows: { rule: string; target: string; source?: "project" | "convention" | "design-adherence" }[],
): Promise<void> {
  if (rows.length === 0) return;
  try {
    const { openTelemetryDb, TELEMETRY_DB_PATH } = await import("./self-improving/telemetry.js");
    const { recordViolation } = await import("./self-improving/metrics.js");
    const { config } = await import("./config.js");
    const { ensureDir } = await import("./utils/files.js");
    const { join, dirname } = await import("node:path");

    const dbPath = join(config.rootDir, TELEMETRY_DB_PATH);
    await ensureDir(dirname(dbPath));
    const db = openTelemetryDb(dbPath);
    try {
      const timestamp = new Date().toISOString();
      // One write for all: each write of its own waits for the disk, and one line can give a thousand findings.
      db.exec("BEGIN");
      for (const row of rows) {
        recordViolation(db, { rule: row.rule, target: row.target, project, timestamp, source: row.source });
      }
      db.exec("COMMIT");
    } finally {
      db.close();
    }
  } catch {
    // best-effort: swallow telemetry errors
  }
}

async function cmdLoopMetrics(data: any): Promise<void> {
  const { config } = await import("./config.js");
  const { join } = await import("node:path");
  const { fileExists } = await import("./utils/files.js");
  const { openTelemetryDb, TELEMETRY_DB_PATH } = await import("./self-improving/telemetry.js");
  const { buildDigest } = await import("./self-improving/metrics.js");
  const { readActivityEvents, ACTIVITY_EVENTS_PATH } = await import("./activity/store.js");
  const { derivePostureMetrics } = await import("./activity/posture-metrics.js");

  const dbPath = resolveAgainstRoot(config.rootDir, join, data?.telemetryDb ?? TELEMETRY_DB_PATH);
  // No telemetry yet → an in-memory store yields the zeroed digest shape.
  const db = openTelemetryDb((await fileExists(dbPath)) ? dbPath : ":memory:");

  // The posture section derives from the activity JSONL log, a separate store;
  // a missing file reads as an empty event list → the zeroed posture shape.
  const storePath = resolveAgainstRoot(config.rootDir, join, ACTIVITY_EVENTS_PATH);
  const { events } = await readActivityEvents(storePath);
  const posture = derivePostureMetrics(events);

  try {
    succeed({ digest: buildDigest(db, posture) });
  } finally {
    db.close();
  }
}

async function cmdRecall(data: any): Promise<void> {
  console.log(await readOnly("recall", data) as string);
}

async function cmdLogActivity(data: any): Promise<void> {
  const { config } = await import("./config.js");
  const { validateLogActivity, logActivityEvent } = await import("./activity/emit.js");

  const reason = validateLogActivity(data ?? {});
  if (reason !== null) fail(reason);

  const result = await logActivityEvent(config.rootDir, {
    kind: data.kind,
    project: data.project,
    milestone: data.milestone,
    task: data.task,
    ref: data.ref,
    meta: data.meta,
  });
  succeed(result);
}

// Read-only: a month's working days split per project in proportion to measured attended time,
// with named additions for work the tools cannot see. Every figure carries its basis; the operator
// adjusts before the numbers leave the repo.
async function cmdEffortMonth(data: any): Promise<void> {
  const month = data?.month;
  if (typeof month !== "string" || month === "") {
    fail('Missing required: month (YYYY-MM). Optional: holidays[] (YYYY-MM-DD), hoursPerDay, additions[{project,hours,reason}], idleGapMinutes');
  }
  const { config } = await import("./config.js");
  const { effortMonth } = await import("./activity/effort-month.js");
  try {
    // Workspace mode splits the month across the projects of every mounted workspace.
    const { workspaceContext } = await import("./workspaces/commands.js");
    succeed(
      await effortMonth({
        rootDir: config.rootDir,
        projectsDir: config.projectsDir,
        ...workspaceContext(config.instance),
        month,
        ...(Array.isArray(data.holidays) ? { holidays: data.holidays.map(String) } : {}),
        ...(typeof data.hoursPerDay === "number" ? { hoursPerDay: data.hoursPerDay } : {}),
        ...(Array.isArray(data.additions) ? { additions: data.additions } : {}),
        ...(typeof data.idleGapMinutes === "number" ? { idleGapMinutes: data.idleGapMinutes } : {}),
      }),
    );
  } catch (error) {
    fail((error as Error).message);
  }
}

async function cmdActivity(data: any): Promise<void> {
  succeed(await readOnly("activity", data));
}

/** One mounted workspace by name, or the failure that says which names exist. */
async function memoryWorkspace(name: unknown, command: string) {
  const config = await workspaceConfig();
  if (typeof name !== "string" || name === "") fail(`Missing required: workspace (${command})`);
  const workspace = config.instance.workspaces.find((candidate) => candidate.name === name);
  if (workspace === undefined) fail(`Unknown workspace "${name}". Mounted: ${config.instance.workspaces.map((candidate) => candidate.name).join(", ")}`);
  return { config, workspace };
}

/** What needs compacting; with dueLine, only the session-start line, or nothing. */
async function cmdMemoryScan(data: unknown): Promise<void> {
  const input = onlyFields(data, "memory-scan", ["workspace", "dueLine"]);
  const config = await workspaceConfig();
  const { compactionDueLine, scanMemory } = await import("./memory/scan.js");
  const { createClock } = await import("./utils/clock.js");
  const now = createClock()();
  if (input.dueLine === true) {
    const { join } = await import("node:path");
    const { NIGHTS_DIR } = await import("./workspaces/part-settings.js");
    const line = compactionDueLine(config.instance, join(config.nightShiftDir, NIGHTS_DIR), now);
    return finishWith(0, "stdout", line === "" ? "" : `${line}\n`);
  }
  if (input.workspace !== undefined) {
    const { workspace } = await memoryWorkspace(input.workspace, "memory-scan");
    succeed(scanMemory(config.instance, workspace, now));
  }
  succeed({ workspaces: config.instance.workspaces.map((workspace) => scanMemory(config.instance, workspace, now)) });
}

/** A plan given inline or as the path of a JSON file, validated. */
async function compactPlanFrom(value: unknown, command: string) {
  const { compactPlanSchema } = await import("./memory/compact.js");
  let raw = value;
  if (typeof value === "string") {
    const { readFile } = await import("node:fs/promises");
    try {
      raw = JSON.parse(await readFile(value, "utf-8"));
    } catch (error) {
      fail(`${command}: could not read the plan at ${value}: ${(error as Error).message}`);
    }
  }
  const parsed = compactPlanSchema.safeParse(raw);
  if (!parsed.success) fail(`${command}: invalid plan: ${parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`);
  return parsed.data;
}

/** Everything the apply command would refuse or hold back, without writing anything. */
async function cmdMemoryCompactCheck(data: unknown): Promise<void> {
  const input = onlyFields(data, "memory-compact-check", ["workspace", "plan", "firstPass"]);
  const { config, workspace } = await memoryWorkspace(input.workspace, "memory-compact-check");
  const plan = await compactPlanFrom(input.plan, "memory-compact-check");
  const { checkPlan } = await import("./memory/compact.js");
  const check = await checkPlan(plan, config.instance, workspace, { firstPass: input.firstPass === true });
  if (!check.ok) return finishWith(1, "stderr", `${JSON.stringify({ error: "the plan would be refused", details: check }, null, 2)}\n`);
  succeed(check);
}

/** The one path that persists memory without per-item approval: see memory/compact.ts for what bounds it. */
async function cmdMemoryCompactApply(data: unknown): Promise<void> {
  const input = onlyFields(data, "memory-compact-apply", ["workspace", "plan", "firstPass"]);
  const { config, workspace } = await memoryWorkspace(input.workspace, "memory-compact-apply");
  const plan = await compactPlanFrom(input.plan, "memory-compact-apply");
  const { applyPlan, CompactRefused } = await import("./memory/compact.js");
  const { createClock } = await import("./utils/clock.js");
  try {
    succeed(await applyPlan(plan, config.instance, workspace, { now: createClock()(), firstPass: input.firstPass === true }));
  } catch (error) {
    fail((error as Error).message, error instanceof CompactRefused ? { refusals: error.refusals } : undefined);
  }
}

/** Counts logged rule uses into their files: plain code, no model, one commit inside the workspace. */
async function cmdMemoryFold(data: unknown): Promise<void> {
  const input = onlyFields(data, "memory-fold", ["workspace"]);
  const { config, workspace } = await memoryWorkspace(input.workspace, "memory-fold");
  const { foldUses } = await import("./memory/fold.js");
  const { CompactRefused } = await import("./memory/compact.js");
  const { createClock } = await import("./utils/clock.js");
  try {
    succeed(await foldUses(config.instance, workspace, createClock()()));
  } catch (error) {
    fail((error as Error).message, error instanceof CompactRefused ? { refusals: error.refusals } : undefined);
  }
}

/** Without confirm, the plan and nothing else; with the plan's confirm value, the sessions. */
async function cmdMemoryRecallEval(data: unknown): Promise<void> {
  const input = onlyFields(data, "memory-recall-eval", ["workspace", "model", "repeat", "confirm"]);
  const { config, workspace } = await memoryWorkspace(input.workspace, "memory-recall-eval");
  if (input.model !== undefined && typeof input.model !== "string") fail("Invalid memory-recall-eval input: model must be a string");
  if (input.repeat !== undefined && typeof input.repeat !== "number") fail("Invalid memory-recall-eval input: repeat must be a number");
  const options = { ...(input.model === undefined ? {} : { model: input.model as string }), ...(input.repeat === undefined ? {} : { repeat: input.repeat as number }) };
  const { planRecallEval, runRecallEval } = await import("./evals/recall-eval.js");
  const { createClock } = await import("./utils/clock.js");
  try {
    if (input.confirm === undefined) succeed(planRecallEval(workspace, options, config.instance));
    const result = await runRecallEval(config.instance, workspace, options, String(input.confirm), {
      install: config.instance,
      environment: process.env,
      now: createClock()(),
      progress: (line) => process.stderr.write(`${line}\n`),
    });
    succeed({ ...result, results: undefined });
  } catch (error) {
    fail((error as Error).message);
  }
}

async function reviewCheckDeps(): Promise<import("./tasks/close-checks.js").CloseChecksDeps> {
  const { closeDepsFor } = await import("./tasks/close-checks.js");
  const { context, heavy } = await checkSetup();
  return closeDepsFor(context, heavy, (text) => void process.stderr.write(text));
}

/** Without confirm, the plan of a review and nothing else; with the plan's confirm value, one session; with show, a record printed. */
async function cmdReviewChange(data: unknown): Promise<void> {
  const input = onlyFields(data, "review-change", ["project", "from", "model", "repository", "paths", "spec", "plan", "milestone", "marks", "disputes", "confirm", "show", "page"]);
  const { confirm, show, page, ...given } = input;
  if (confirm !== undefined && typeof confirm !== "string") fail("Invalid review-change input: confirm must be the plan's confirm value");
  if (show !== undefined && show !== true && typeof show !== "string") fail("Invalid review-change input: show must be true, or the name of a record");
  const { config } = await import("./config.js");
  const { findProject } = await import("./workspaces/resolve.js");
  try {
    if (page !== undefined) {
      const isAlone = Object.keys(given).every((field) => field === "project") && confirm === undefined && show === undefined;
      if (typeof given.project !== "string" || given.project === "" || !isAlone || (page !== true && typeof page !== "string")) fail("Invalid review-change input: page takes the project and nothing else, and is true or the name of a record");
      const { askedPage } = await import("./review/page.js");
      const found = await askedPage(config.rootDir, given.project as string, page as true | string);
      if (found === null) fail(`No review with marks ${page === true ? "" : `named ${String(page)} `}is on record for ${String(given.project)}`);
      succeed({ project: given.project, ...found });
    }
    if (show !== undefined) {
      const others = Object.keys(given).filter((field) => field !== "project");
      if (typeof given.project !== "string" || given.project === "" || others.length > 0 || confirm !== undefined) fail("Invalid review-change input: show takes the project and nothing else");
      const { showReview } = await import("./review/rounds.js");
      const found = await showReview(config.rootDir, given.project, show);
      if (found === null) {
        if (show === true) succeed({ project: given.project, message: `No review of ${given.project} is on record` });
        fail(`No review named ${String(show)} is on record for ${given.project}`);
      }
      succeed({ project: given.project, ...found });
    }
    const { planReviewChange, ReviewChangeError } = await import("./review/plan.js");
    const { runReviewChange } = await import("./review/run.js");
    const { ReviewCopyError } = await import("./review/copy.js");
    const { createClock } = await import("./utils/clock.js");
    const context = {
      codebasesDir: config.codebasesDir,
      projectDir: (project: string) => findProject(config.instance, project)?.dir ?? null,
      install: config.instance,
      environment: process.env,
    };
    try {
      if (confirm === undefined) succeed(await planReviewChange(given, context));
      const result = await runReviewChange(given, confirm as string, {
        ...context,
        // The brief and the guard are the running command's own, of its own version, whichever engine the install records.
        engineDir: commandEngineDir(fileURLToPath(import.meta.url)),
        cliPath: fileURLToPath(import.meta.url),
        now: createClock()(),
        progress: (line) => process.stderr.write(`${line}\n`),
        ...(given.marks === true ? { checks: await reviewCheckDeps() } : {}),
      });
      if (result.outcome === "check-failed") succeed({ record: result.record, outcome: result.outcome, next: result.next, checks: result.checks, findings: result.lines });
      succeed({ record: result.record, outcome: result.outcome, ...(result.reason === undefined ? {} : { reason: result.reason }), ...(result.next === undefined ? {} : { next: result.next }), findings: result.lines, ...(result.checks === undefined ? {} : { checks: result.checks }), tokens: result.tokens, session: result.session, keptFiles: result.keptFiles, changeFolder: result.changeFolder });
    } catch (error) {
      if (error instanceof ReviewChangeError || error instanceof ReviewCopyError) fail(error.message);
      throw error;
    }
  } catch (error) {
    fail((error as Error).message);
  }
}

/** The person's answer to a review's page, saved for their yes; only keep writes it. */
async function cmdReviewAnswer(data: unknown): Promise<void> {
  const { config } = await import("./config.js");
  const { saveReviewAnswer } = await import("./review/reply.js");
  try {
    succeed(await saveReviewAnswer(data, config));
  } catch (error) {
    fail((error as Error).message);
  }
}

/** Set where the install's models come from: the sign-in is tested with no model run, and written only when the test passes. */
async function cmdModelsSetup(data: unknown): Promise<void> {
  const { SETUP_FIELDS, setUpModels } = await import("./models/setup.js");
  const input = onlyFields(data, "models-setup", [...SETUP_FIELDS]);
  const config = await workspaceConfig();
  try {
    succeed(await setUpModels(input, config.instance));
  } catch (error) {
    fail((error as Error).message);
  }
}

/** The spending limit, changed only by a person typing yes in a terminal. */
async function cmdModelsLimit(data: unknown): Promise<void> {
  const input = onlyFields(data, "models-limit", [...(await import("./models/limit-command.js")).LIMIT_FIELDS]);
  const config = await workspaceConfig();
  const { changeSpendingLimit, LimitCommandError } = await import("./models/limit-command.js");
  const { LimitWriteError } = await import("./models/limit.js");
  const { createInterface } = await import("node:readline");
  const isTerminal = process.stdin.isTTY === true && process.stderr.isTTY === true;
  try {
    succeed(
      await changeSpendingLimit(input, {
        rootDir: config.rootDir,
        environment: process.env,
        terminal: {
          isTerminal,
          show: (text) => process.stderr.write(`${text}\n`),
          ask: (question) =>
            new Promise((resolve) => {
              const lines = createInterface({ input: process.stdin, output: process.stderr });
              lines.question(question, (line) => {
                lines.close();
                resolve(line);
              });
            }),
        },
      }),
    );
  } catch (error) {
    if (error instanceof LimitCommandError || error instanceof LimitWriteError) fail(error.message);
    throw error;
  }
}

/** What the next model session would use; read-only. */
async function cmdModelsStatus(data: unknown): Promise<void> {
  const input = onlyFields(data, "models-status", ["check"]);
  if (input.check !== undefined && typeof input.check !== "boolean") fail("Invalid models-status input: check must be true or false");
  const config = await workspaceConfig();
  const { modelsStatus, modelsStatusChecked } = await import("./models/status.js");
  succeed(input.check === true ? await modelsStatusChecked(config.rootDir, config.instance.workspaces, process.env) : modelsStatus(config.rootDir, config.instance.workspaces, process.env));
}

async function cmdScanStale(data: any): Promise<void> {
  const { date } = data;
  if (!date) fail("Missing required: date (YYYY-MM-DD)");

  const { config } = await import("./config.js");
  const { join } = await import("node:path");
  const { readdir } = await import("node:fs/promises");
  const { fileExists } = await import("./utils/files.js");
  const { readMetadata } = await import("./self-improving/metadata.js");
  const { detectStale } = await import("./self-improving/decay.js");

  const items: Array<import("./self-improving/decay.js").StaleItem> = [];

  async function loadItems(absoluteDir: string, isSkillDir: boolean): Promise<void> {
    let dirents;
    try {
      dirents = await readdir(absoluteDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const dirent of dirents) {
      if (dirent.name.startsWith("_") || dirent.name.startsWith(".")) continue;
      let file: string;
      if (isSkillDir) {
        if (!dirent.isDirectory()) continue;
        file = join(absoluteDir, dirent.name, "SKILL.md");
      } else {
        if (!dirent.isFile() || !dirent.name.endsWith(".md")) continue;
        file = join(absoluteDir, dirent.name);
      }
      await loadItem(file);
    }
  }

  async function loadItem(file: string): Promise<void> {
    if (!(await fileExists(file))) return;
    // Tolerate malformed frontmatter: such items simply contribute no
    // lifecycle data and are not decay candidates.
    let frontmatter: Record<string, unknown>;
    try {
      ({ frontmatter } = await readMetadata(file));
    } catch {
      return;
    }
    items.push({
      path: file,
      added: typeof frontmatter["added"] === "string" ? frontmatter["added"] : undefined,
      lastUsed: typeof frontmatter["last-used"] === "string" ? frontmatter["last-used"] : undefined,
      useCount: typeof frontmatter["use-count"] === "number" ? frontmatter["use-count"] : 0,
      provisional: frontmatter["provisional"] === true,
    });
  }

  // Which profile files and memory folders to read: the one profile (and the memory folder when asked)
  // in legacy mode; in workspace mode the named workspace's, or every workspace's when none is named.
  const { staleScanFiles } = await import("./self-improving/workspace-apply.js");
  let scanFiles;
  try {
    scanFiles = staleScanFiles(config.instance, {
      ...(typeof data.workspace === "string" ? { workspace: data.workspace } : {}),
      ...(typeof data.profileFile === "string" ? { profileFile: data.profileFile } : {}),
      ...(typeof data.memoryDir === "string" ? { memoryDir: data.memoryDir } : {}),
    });
  } catch (error: any) {
    fail(error?.message ?? String(error));
  }

  // The wrappers carry none of the lifecycle fields, so with no folder given the scan reads each skill's own file.
  if (data.skillsDir === undefined) {
    const { staleScanSkills } = await import("./self-improving/workspace-apply.js");
    for (const file of staleScanSkills(config.instance, engineDirForReading(config))) await loadItem(file);
  } else {
    await loadItems(resolveAgainstRoot(config.rootDir, join, data.skillsDir), true);
  }
  for (const memoryDir of scanFiles.memoryDirs) {
    await loadItems(resolveAgainstRoot(config.rootDir, join, memoryDir), false);
  }

  // Line-level decay: profile.md facts + conventions.md ## Learned Conventions
  // bullets, flagged on provenance-date freshness. Relative paths are kept on the
  // candidate so a "file#id" path doubles as the decay-proposal target. Absent
  // files contribute nothing; only the Learned Conventions section is read.
  const { parseLineItems, detectStaleLines } = await import("./self-improving/line-items.js");
  const { readMarkdown } = await import("./utils/files.js");
  const lineItems: Array<import("./self-improving/line-items.js").LineItem> = [];
  const { staleScanConventions } = await import("./self-improving/workspace-apply.js");
  const conventionFiles =
    typeof data.conventionsFile === "string" ? [data.conventionsFile] : staleScanConventions(config.instance, engineDirForReading(config));
  for (const conventionsRel of conventionFiles) {
    const conventionsPath = resolveAgainstRoot(config.rootDir, join, conventionsRel);
    if (await fileExists(conventionsPath)) {
      lineItems.push(...parseLineItems(await readMarkdown(conventionsPath), conventionsRel, "Learned Conventions"));
    }
  }
  for (const profileRel of scanFiles.profiles) {
    const profilePath = resolveAgainstRoot(config.rootDir, join, profileRel);
    if (await fileExists(profilePath)) {
      lineItems.push(...parseLineItems(await readMarkdown(profilePath), profileRel));
    }
  }

  const decayOptions = {
    now: date,
    provisionalTrialDays: data.provisionalTrialDays,
    stalenessDays: data.stalenessDays,
  };
  const candidates = [...detectStale(items, decayOptions), ...detectStaleLines(lineItems, decayOptions)];
  succeed({ scanned: items.length + lineItems.length, candidates });
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  blockPipedOutput();
  const { command, data } = parseArgs();

  const handlers: Record<string, (data: any) => Promise<void>> = {
    "create-spec": cmdCreateSpec,
    "create-plan": cmdCreatePlan,
    "claim-task": cmdClaimTask,
    "update-status": cmdUpdateStatus,
    "complete": cmdComplete,
    "looks": cmdLooks,
    "history-move": cmdHistoryMove,
    "room-start": cmdRoomStart,
    "found-later": cmdFoundLater,
    "checkpoint": cmdCheckpoint,
    "resume": cmdResume,
    "init": cmdInit,
    "milestones": cmdMilestones,
    "next-tasks": cmdNextTasks,
    "sync-conv": cmdSyncConv,
    "sync-history": cmdSyncHistory,
    "revert-milestone": cmdRevertMilestone,
    "validate": cmdValidate,
    "review-plan": cmdReviewPlan,
    "quality-gate": cmdQualityGate,
    "refresh-tokens": cmdRefreshTokens,
    "refresh-graph": cmdRefreshGraph,
    "query-graph": cmdQueryGraph,
    "eval-run": cmdEvalRun,
    "eval-baseline": cmdEvalBaseline,
    "eval-delta": cmdEvalDelta,
    "eval-mine": cmdEvalMine,
    "routing-report": cmdRoutingReport,
    "set-model-tier": cmdSetModelTier,
    "propose": cmdPropose,
    "apply-proposal": cmdApplyProposal,
    "record-funnel": cmdRecordFunnel,
    "record-question": cmdRecordQuestion,
    "knowledge-scaffold": cmdKnowledgeScaffold,
    "knowledge-propose": cmdKnowledgePropose,
    "knowledge-place": cmdKnowledgePlace,
    "knowledge-search": cmdKnowledgeSearch,
    "knowledge-drift": cmdKnowledgeDrift,
    "knowledge-gaps": cmdKnowledgeGaps,
    "benchmark-run": cmdBenchmarkRun,
    "benchmark-task-scaffold": cmdBenchmarkTaskScaffold,
    "benchmark-task-check": cmdBenchmarkTaskCheck,
    "benchmark-report": cmdBenchmarkReport,
    "benchmark-status": cmdBenchmarkStatus,
    "benchmark-stop": cmdBenchmarkStop,
    "night-queue": cmdNightQueue,
    "night-skip": cmdNightSkip,
    "night-weekly-override": cmdNightWeeklyOverride,
    "night-shift-run": cmdNightShiftRun,
    "night-status": cmdNightStatus,
    "night-stop": cmdNightStop,
    "night-report": cmdNightReport,
    "night-shift-install": cmdNightShiftInstall,
    "heavy-run": cmdHeavyRun,
    "tests-for": cmdTestsFor,
    "env-names": cmdEnvNames,
    "what-changed": cmdWhatChanged,
    "housekeeping": cmdHousekeeping,
    "product-classify": cmdProductClassify,
    "scan-personal": cmdScanPersonal,
    "export-product": cmdExportProduct,
    "workspace-init": cmdWorkspaceInit,
    "workspace-unmount": cmdWorkspaceUnmount,
    "workspace-mount": cmdWorkspaceMount,
    "project-move": cmdProjectMove,
    "workspaces": cmdWorkspaces,
    "tools-install": cmdToolsInstall,
    "browser-check": cmdBrowserCheck,
    "browser-install": cmdBrowserInstall,
    "engine-verify": cmdEngineVerify,
    "install-init": cmdInstallInit,
    "migrate-instance": cmdMigrateInstance,
    "release-build": cmdReleaseBuild,
    "layers": cmdLayers,
    "where": cmdWhere,
    "boundary-check": cmdBoundaryCheck,
    "upgrade": cmdUpgrade,
    "engine-paths": cmdEnginePaths,
    "engine-drift": cmdEngineDrift,
    "snapshot-metrics": cmdSnapshotMetrics,
    "import-transcripts": cmdImportTranscripts,
    "usage-report": cmdUsageReport,
    "review-data-point": cmdReviewDataPoint,
    "unblacklist": cmdUnblacklist,
    "find": cmdFind,
    "brief": cmdBrief,
    "recall": cmdRecall,
    "record-use": cmdRecordUse,
    "promote": cmdPromote,
    "skills-map": cmdSkillsMap,
    "flag-similar": cmdFlagSimilar,
    "retire": cmdRetire,
    "sync-wrappers": cmdSyncWrappers,
    "settle-clash": cmdSettleClash,
    "gen-init-files": cmdGenInitFiles,
    "gen-stats": cmdGenStats,
    "gen-dashboard": cmdGenDashboard,
    "serve": cmdServe,
    "devices": cmdDevices,
    "host-service": cmdHostService,
    "devices-code": cmdDevicesCode,
    "annotate-proxy": cmdAnnotateProxy,
    "launch-ui": cmdLaunchUi,
    "marks": cmdMarks,
    "loop-metrics": cmdLoopMetrics,
    "scan-stale": cmdScanStale,
    "memory-scan": cmdMemoryScan,
    "memory-compact-check": cmdMemoryCompactCheck,
    "memory-compact-apply": cmdMemoryCompactApply,
    "memory-fold": cmdMemoryFold,
    "proposal-save": cmdProposalSave,
    "hand-over": cmdHandOver,
    "hand-over-in": cmdHandOverIn,
    "hand-over-answer": cmdHandOverAnswer,
    "hand-over-back": cmdHandOverBack,
    "hand-over-open": cmdHandOverOpen,
    "rules-propose": cmdRulesPropose,
    "rules-signs": cmdRulesSigns,
    "rules-move-check": cmdRulesMoveCheck,
    "rules-move-save": cmdRulesMoveSave,
    "rules-move-back": cmdRulesMoveBack,
    "rules-note": cmdRulesNote,
    "keep": cmdKeep,
    "rules-set": cmdRulesSet,
    "rules-status": cmdRulesStatus,
    "rules-called": cmdRulesCalled,
    "memory-recall-eval": cmdMemoryRecallEval,
    "review-change": cmdReviewChange,
    "review-answer": cmdReviewAnswer,
    "models-setup": cmdModelsSetup,
    "models-limit": cmdModelsLimit,
    "models-status": cmdModelsStatus,
    "activity": cmdActivity,
    "effort-month": cmdEffortMonth,
    "log-activity": cmdLogActivity,
    "timeline": cmdTimeline,
    "correct": cmdCorrect,
    "setup": cmdSetup,
  };

  const handler = handlers[command];
  if (!handler) {
    const { nearestNames } = await import("./workspaces/resolve.js");
    fail(`Unknown command: "${command}". The nearest names: ${nearestNames(command, Object.keys(handlers)).join(", ")}. The word help in its place lists every command.`);
  }

  const refusal = leftOut(command);
  if (refusal !== undefined) fail(refusal);

  // Mandatory setup gate: refuse the project-workflow commands while setup
  // is incomplete. Grandfathering-aware (absent state file → not gated), so a
  // pre-gate install — including the operator's live repo — is never blocked.
  const { GATED_COMMANDS } = await import("./setup/gate.js");
  if (GATED_COMMANDS.has(command)) {
    const { config } = await import("./config.js");
    const { join } = await import("node:path");
    const { readSetupState, SETUP_STATE_PATH } = await import("./setup/state.js");
    const { isBlocked, gateMessage } = await import("./setup/gate.js");
    const state = await readSetupState(join(config.rootDir, SETUP_STATE_PATH));
    if (isBlocked(state, command)) fail(gateMessage(command));
  }

  await handler(await withFolderName(command, data));
}

/** The input with its project under the folder's own name; one without a project is not looked at, so that a command needing no instance runs without one. */
async function withFolderName(command: string, data: unknown): Promise<unknown> {
  if (typeof (data as { project?: unknown } | null)?.project !== "string") return data;
  const { config } = await import("./config.js");
  const { withProjectName } = await import("./workspaces/commands.js");
  try {
    return withProjectName(config.instance, command, data);
  } catch (error) {
    if (error instanceof CommandError) fail(error.message);
    throw error;
  }
}

main().catch((err) => {
  console.error(JSON.stringify({ error: plainly(err.message || String(err)) }));
  process.exit(1);
});
