# Project knowledge base

A project's knowledge base says how the project works now: what is true, where in the code it lives, why it is that way, and what people commonly misread. It is read progressively. A one-screen index names every topic with a one-line answer, and each topic has one page. Questions go to the steward, an agent role that answers from the pages with sources and a date and keeps them current.

The knowledge base holds current truth only. History stays in `summary.md`, reasons in `decisions/`, intended change in specs, plans and state. The rule naming each kind of fact's home is in `domains/it/agent-rules.md` (Knowledge Base).

## Layout

```
workspaces/{ws}/projects/{project}/knowledge/
  INDEX.md          the one-screen index
  _template.md      the page template the scaffold copies
  {topic}.md        one page per topic
```

- Pages are flat: one file per topic, named `{topic}.md` in kebab-case, no subdirectories.
- A file whose name starts with an underscore is not a page. The checks, search, drift and the knowledge line ignore it.
- A project without `knowledge/` is valid. Every command returns an empty result for it, never an error.

## Repository keys

A page names the code it describes per repository. A repository is named by its path relative to `codebases/`: `acme/acme-api`, `acme/acme-web`, or `duncan` for a single-repository project. The repository is `codebases/{key}`, and it counts as a repository only when that directory is the top level of its own git work tree. A plain folder inside another repository is not one.

## Page frontmatter

```yaml
---
topic: roles
title: Roles and permissions
aliases: [org admin, orgRole]
sources:
  acme/acme-api: [src/roles/role-table.ts, src/auth/]
verified:
  acme/acme-api:
    date: "2026-10-20"
    commit: "4f2c9e1"
---
```

| Field | Required | Meaning |
|---|---|---|
| `topic` | yes | Equals the file stem. |
| `title` | yes | The human title. |
| `aliases` | no | Other names a question might use for the topic. Search matches them as phrases. |
| `sources` | no | Repository key to a list of repository-relative paths. A path ending in a slash is a directory and covers everything under it. Paths are read posix-normalised (`./src//auth/` is `src/auth/`); an empty path, `.` (the whole repository), an absolute path or one leaving the repository is invalid. |
| `verified` | with sources | Repository key to a stamp: `date` (YYYY-MM-DD) and `commit` (a 7 to 40 character hex sha) the page was last checked against. Every repository in `sources` needs a stamp; a stamp for a repository not in `sources` is an error. |
| `connects` | no | The other projects the topic is connected to, each with a few words on how. See Connected projects. |

Quote the commit. A sha made only of digits otherwise reads as a number. Stamp the tip of the repository's default branch (the `head` drift reports), never a feature branch's head: drift measures against the default branch and reports a stamp it does not contain as an unknown commit. A page with no sources is valid and reported by drift as untracked.

## Connected projects

`connects` is a list. Each entry has `project`, the name of a project of the install as its folder is called, at most 255 characters, and `how`, one line of at most 200 characters. An entry takes no other key. A page holds at most 50 entries. `validate` names a malformed entry and what stands past the fiftieth, and the rest is read.

A person keeps a photo archive, `photo-archive`, and the machine it runs on, `home-server`. The page on uploads in `photo-archive` says:

```yaml
connects:
  - project: home-server
    how: Stores the uploaded files and backs them up every night.
```

Write a connection when a change to the topic has to be looked at in the other project too, or a question about the topic cannot be answered without it: a shared sign-in, data one writes and the other reads, a service one runs for the other. A link is enough when the reader only needs to know where to read more, and a decision or spec of the project itself is linked under Why.

The name of the project is itself told to whoever reads the page, and so are the words. A workspace's boundary decides what the commands tell:

- A page of a workspace that never leaves may name any project.
- On a page of a workspace that may be synced, a connection to a project of a workspace that never leaves is told nowhere: not by the search, the graph or the console, and `validate` reports it by the number of its entry, without the name. A name that no workspace holds is treated the same way.
- The name stays written in the file all the same, and the file is synced with its workspace. Take such an entry out.

An install without workspaces counts as one that never leaves. `find` does not show connections.

## Page sections

Every page body carries these level-two headings, in this order. An empty section is allowed (a freshly scaffolded page); a missing heading is not.

- **Current truth**: short statements of how it works now, one fact per bullet. A bullet is the unit search returns.
- **Where in code**: one bullet per place, naming repository key, path and symbol.
- **Why**: relative links to the project's `decisions/` and `specs/` files. Link them, never copy them.
- **Common confusions**: what people misread, one bullet each, stated with the correct reading.
- **Changes**: a dated log, one bullet per change, each starting with YYYY-MM-DD.

Every statement is traceable to a source, and the page's stamps date it.

## The index

`INDEX.md` has a level-one title, one short paragraph saying what the project is, a Stack line, then a `## Topics` heading with one bullet per page:

```markdown
- [Roles and permissions](roles.md) - One effective administrator role per organisation.
```

The bullet is a link to `{topic}.md`, a dash, and the topic's one-line answer. The Topics bullets are the only part tools parse. The index should fit one screen.

## Example page

A fictional project, `acme`:

```markdown
---
topic: roles
title: Roles and permissions
aliases: [org admin, orgRole]
sources:
  acme/acme-api: [src/roles/role-table.ts, src/auth/]
verified:
  acme/acme-api:
    date: "2026-10-20"
    commit: "4f2c9e1"
---

# Roles and permissions

## Current truth

- An organisation has one effective administrator role.
- Members can read records but never approve them.

## Where in code

- acme/acme-api src/roles/role-table.ts ROLE_TABLE
- acme/acme-api src/auth/approve.guard.ts ApproveGuard

## Why

- [Single administrator role](../decisions/2026-09-01-single-admin-role.md)

## Common confusions

- The member value orgRole exists in the schema but nothing sets it.

## Changes

- 2026-10-20 Page written from the role table and the approve guard.
```

## Commands

All are workflow CLI commands, run as `node mcp-server/dist/cli.js <command> '<json>'`. None runs a model. The full reference is `mcp-server/TOOLS.md`.

- `knowledge-scaffold` (`project`, optional `topics`): creates `INDEX.md` and `_template.md` when absent, and a page plus an index bullet for each named topic. Never overwrites a file; a second identical run creates nothing.
- `knowledge-propose` (`project`, `pages`, optional `leaveOut`, `about`): takes the statements a session wrote, each with its source, makes the pages, the index lines and the stamps from them, and saves all of it as one proposal. Refused by the page's name: a statement without a source or with one that does not exist, a statement that stands on two pages, a text with the form of a secret, a page without its one line. One yes through `keep` writes every page and makes the folder and the index when there are none; without it nothing is written. A page given `connects` gets that list in place of the one that stands. A page left out by its name in `leaveOut` is not in the proposal. Given no pages, it names up to five topics the knowledge base lacks, from the project's newest decisions.
- `knowledge-search` (`query`, optional `project`, `limit`, `budget`): ranked hits by alias, title and text, each with topic, title, page path, verified date and up to three matching Current truth or Common confusions lines, and the page's connected projects with their words, with the whole printed result held to a character budget (default 1500). A question that names a connected project finds the page.
- `knowledge-drift` (`project`): for each page, whether commits on the repository's default branch (`origin/HEAD`'s branch, else `main`, else `master`, else `HEAD`; named in `ref`) since its verified commit touched its sources, and whether every source exists at that branch's tip (a missing one is listed in `missingSources` and makes the page stale). Statuses: fresh, stale, untracked, unverifiable, with a `reason` for an unverifiable repository. Reads git only and writes nothing.
- `knowledge-gaps` (optional `project`, `since`): the questions the knowledge base could not answer, from the questions store, grouped by project.
- `record-question` takes `sourceKind` (knowledge, code or none), `gap` and `closesGap`, so every ask records where its answer came from and a later answer can close a gap.
- `validate` reports the knowledge rules: `knowledge-frontmatter-invalid`, `knowledge-section-missing`, `knowledge-index-missing`, `knowledge-index-entry-without-page`, `knowledge-page-not-indexed`, `knowledge-source-missing`, `knowledge-repository-missing`, `knowledge-stamp-invalid`. Under `knowledge-frontmatter-invalid` it also reports a connection to a project the install does not hold, to the page's own project, one named twice, and one from a workspace that may be synced to a project of one that never leaves. `knowledge-source-missing` reads the repository's working tree, so it is checked only when that tree is on the default branch; on another branch or a detached HEAD it is skipped, and drift reports a missing source instead.
- `complete`, and `update-status` when it closes a plan phase, add a `knowledge` field naming the pages whose sources the work's task files touched. `complete` adds under `lacks` what the knowledge base says nothing of: with the pages at most five topics, from the plan's spec, its decisions and the folders it changed, also where there is no knowledge base yet. Both remind the session to propose the pages with `knowledge-propose`, once at the end of the work.

## In the graph and the console

- `refresh-graph` reads every page as a `topic` node, with the page's aliases, a `describes` edge to a `codepath` node for each source path, and a `cites` edge to each spec or decision its Why section links to. Pages that list the same file meet at its codepath node. A topic also has a `connects` edge to each connected project that is there and may be told, without the words.
- `find` reads every page as one of its sources, and on Claude Code the hook on messages gives a passage of a page when it matches the message strongly.
- `query-graph` opens with the line of a topic that the question names by its name, its full title or an alias: its title, one-line answer, page path and verified date. At most two topic lines are shown.
- `serve` shows the knowledge base at `/knowledge/{project}`, the index with each topic's answer, verified date and freshness. Each page is at `/knowledge/{project}/{topic}`, with its connected projects and with a card listing the commits since verification when the page is stale. Search is at `/knowledge/{project}?q=`, each hit with the connected projects of its page. The project page links to the index when the project has `knowledge/INDEX.md`.

## The steward

The steward is defined by one playbook, `domains/it/playbooks/knowledge/SKILL.md`, with generated wrappers (`/knowledge` on Claude Code, Gemini CLI and Cursor). It writes the project's `knowledge/` through `knowledge-propose` and one yes, and the questions store, and never edits code, workflow state or other context files.

- **Ask** (`/knowledge {project} ask {question}`): runs in a fresh context, searches first, reads the top page, reads code only when the pages do not settle it, and returns a short answer block: the answer, its source kind, its sources, its freshness, and whether a gap was filed. It records the ask, filing a gap when the answer did not come from the pages.
- **Maintain** (`/knowledge {project} maintain`): works the drift report and the open gaps. It brings stale pages up to date, stamped at the default branch's tip, writes each gap's fact onto a page as a statement of how things work (never as the question and its answer; the questions store stays the record of what was asked) and closes the gap, or starts a first knowledge base from the project's decisions when none exists. The person is asked once, for all of it. It finishes by running validate and drift.
