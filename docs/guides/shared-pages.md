# Shared pages: the first day

For two or three developers who want to share what is known about one project: how it works and what was decided. The pages lie in the repository of the project's code, in `docs/project/`. Each of you has Duncan on your own machine. There is no server and no new sign-in. Colleagues who are no developers read a copy of the pages in a browser.

The lines below use an invented project, `bakery-shop`, whose code is the repository `bakery/shop-api`. Put your own names in their place, and your own address for `<code-address>` and `<copy-address>`. Run them from the folder of your install.

## Before you start

- The team agrees that the repository gets one folder of plain text.
- Before real content goes in, whoever answers for the project says yes to writing its knowledge down beside the code and in a copy.
- You all use the same release of Duncan.

**Who reads the pages.** Everybody who can read the repository, and the colleagues who read the copy. Write a page as you would write to all of them: about the system, never about what a person did wrong, with no secrets and no personal data.

**What stays private.** Your notes, profile, journal, tasks, memory, specs, plans, states and summaries stay in your own workspace. Nothing is copied from there by itself. That workspace is not backed up by the repository, so back it up yourself. A file that was pushed once stays in the history, also after you delete it.

## The first day

### 1. Install Duncan

Install a release as [installing.md](installing.md) says, and go through the first steps (`/start-here`). Give your workspace the boundary `never-leaves`, and never push it. This shows it:

```bash
./duncan workspaces '{}'
```

### 2. Write the list of words that must not leave

Save this as `.ai/deny-list.yaml` in your install, with your own words: names of clients, of people, of anything that must not be in the repository. Each entry has a name of its own, and Duncan shows that name in place of the word.

```yaml
version: 1
patterns:
  - name: client-name
    pattern: Example Mill
    wholeWord: true
```

A question names the lines that hold such a word, and `scan-personal` (below) stops on them. Neither knows a word that is not on the list.

### 3. Make the project and clone the code

```bash
./duncan init '{"name":"bakery-shop","vision":"Orders for pickup at the counter.","stack":"TypeScript"}'
```

Clone the code under `codebases/`. Every one of you uses the same folder name for the clone, since pages name their code by it.

```bash
git clone <code-address> codebases/bakery/shop-api
```

### 4. Tell Duncan where the pages are

**How a yes works.** Some lines below change pages. Each answers with `text`, the question, and `keep`, the line that does it. Nothing is written until the `keep` line runs. Read the text whole. If you work with an assistant, ask it to run the line, have it show you the text as it is, and give your yes when you are asked. In your own terminal, you run the `keep` line:

```bash
./duncan keep '{"name":"<name>","mark":"<mark>","approved":true}'
```

The answer holds that line with the name and the mark filled in.

**What you type yourself.** An assistant under Duncan's rules does not run `commit`, `push` or `merge`, nor `pull`, nor the `checkout` that takes another's page over yours, nor the block that empties the copy for colleagues: you type those lines yourself.

**The first of you, when you have pages and decisions of your own to share.** They are written into your clone, so take a branch first:

```bash
git -C codebases/bakery/shop-api switch -c shared-pages
```

```bash
./duncan knowledge-place '{"project":"bakery-shop","to":"repository","repository":"bakery/shop-api","topics":"all","decisions":"all"}'
```

The question shows every statement and every line of the index that goes, and names each decision. Read each decision's file before you say yes. If it refuses, it names the file and the line: mend that and ask again.

One question holds 9,000 characters. If it says yours is longer, carry in rounds: `topics` and `decisions` also take a list, such as `"topics":["pickup-slots"],"decisions":["2026-03-04-counter.md"]`. Say yes to each round, then ask for the next with other names. A page that links a decision goes in the same round as that decision or a later one.

 After your yes, what went is moved into folders named `_carried` in your workspace, which no search reads. Nothing is deleted.

Then check what is about to leave, and take it through a pull request:

```bash
git -C codebases/bakery/shop-api add docs/project
```

The scan stops with an error when it finds a word of your list or what looks like a secret, and names file and line. Mend that before you go on.

```bash
./duncan scan-personal '{"root":"codebases/bakery/shop-api/docs/project"}'
```

```bash
./duncan validate '{"project":"bakery-shop"}'
```

```bash
git -C codebases/bakery/shop-api commit -m "Start the shared pages"
```

```bash
git -C codebases/bakery/shop-api push -u origin shared-pages
```

Open the pull request as your team does. A person merges it. Until it is merged and you have pulled, your own answers have these pages only while your clone is on `shared-pages`.

**The second developer, and everybody after.** Once the pages are merged, pull (a team that starts with no pages does the same, and writes its first page as under [A change of code and page](#a-change-of-code-and-page)):

```bash
git -C codebases/bakery/shop-api switch main
git -C codebases/bakery/shop-api pull --ff-only
```

Then set your line, which names the repository in your own `project.md`. It carries no file. The first of you has the line already and leaves this out (asked again, it answers that there is nothing to do):

```bash
./duncan knowledge-place '{"project":"bakery-shop","to":"repository","repository":"bakery/shop-api"}'
```

It asks like the others, so say yes with its `keep` line.

### 5. Ask three questions you know the answer to

```bash
./duncan find '{"question":"How long is a pickup slot?","project":"bakery-shop"}'
./duncan find '{"question":"How are orders paid?","project":"bakery-shop"}'
./duncan find '{"question":"Why does nobody pay on the web?","project":"bakery-shop"}'
```

Each passage names its file and date. `"shared": true` means it comes from the repository, `"own": true` that only you have it, and `moved` that the code has changed since the page was checked. If you get nothing, look that the clone is under the folder name from step 3 and that you have pulled.

Pull before your first question of the day. Answers come from your clone as it lies, and old pages give old answers without a word.

## A change of code and page

Code and page go in one pull request. Take a branch, change the code, and propose the page last, once the code stands: a page proposed before your last edit has to be proposed again.

```bash
git -C codebases/bakery/shop-api switch -c longer-slots
```

Say to your assistant what changed. It writes a line like this one:

```bash
./duncan knowledge-propose '{"project":"bakery-shop","pages":[{"topic":"pickup-slots","answer":"Fifteen minutes each.","facts":[{"says":"A pickup slot lasts fifteen minutes.","source":"bakery/shop-api:src/slots.ts SLOT_MINUTES","replaces":"A pickup slot lasts ten minutes."}],"changed":"Slots are longer, fifteen minutes."}]}'
```

The question shows what is new, what goes and what stays. You answer for every statement on the page, so read the ones that stay too. Look with care at statements about sign-in and rights, keys and personal data, stored data, releases, instructions for agents, and what a law, a client or a standard asks. After your yes:

```bash
git -C codebases/bakery/shop-api add src docs/project
```

Run this before each push, since decisions and pages changed by hand pass no question. It does not look for characters nobody sees, such as a space without width:

```bash
./duncan scan-personal '{"root":"codebases/bakery/shop-api/docs/project"}'
```

```bash
./duncan validate '{"project":"bakery-shop"}'
```

It names a conflict marker, a statement on two pages, a link to a file the repository does not hold, and a page without a sound fingerprint. Then ask whether your pages fit the code on your branch:

```bash
./duncan knowledge-drift '{"project":"bakery-shop","copy":"codebases/bakery/shop-api"}'
```

A page listed as stale is proposed again; `untracked` means the page names no code. A decision is a file in `docs/project/decisions/` that you write yourself: nobody is asked about it, so read it once more with the colleagues in mind. Lay it in that folder itself and in no folder below: `find` would read it there, the console and the graph would not.

```bash
git -C codebases/bakery/shop-api commit -m "Pickup slots of fifteen minutes"
```

```bash
git -C codebases/bakery/shop-api push -u origin longer-slots
```

## When two changes met

Somebody else's change of the same page was merged first. You come second. Do not merge a page by hand: the lines git puts side by side do not say which statement is true. Take their page as it is, and propose your statements on it again. In your branch, with your work committed:

```bash
git -C codebases/bakery/shop-api fetch origin
git -C codebases/bakery/shop-api merge origin/main
```

Git names the files in conflict and stops. Settle the code as you always do. For each page it names, take the one from main, here the page on pickup slots (add `docs/project/knowledge/INDEX.md` to the line if git names it too):

```bash
git -C codebases/bakery/shop-api checkout origin/main -- docs/project/knowledge/pickup-slots.md
git -C codebases/bakery/shop-api add src
git -C codebases/bakery/shop-api commit --no-edit
```

```bash
./duncan knowledge-propose '{"project":"bakery-shop","pages":[{"topic":"pickup-slots","answer":"Twenty minutes each.","facts":[{"says":"A pickup slot lasts twenty minutes.","source":"bakery/shop-api:src/slots.ts SLOT_MINUTES","replaces":"A pickup slot lasts fifteen minutes."}],"changed":"Slots last twenty minutes."}]}'
```

The question shows your statement against theirs. If the two contradict each other, the code decides. If it cannot, talk, and write the reason down as a decision. After your yes:

```bash
git -C codebases/bakery/shop-api add docs/project
git -C codebases/bakery/shop-api commit -m "Pickup slots of twenty minutes"
git -C codebases/bakery/shop-api push -u origin longer-slots
```

**Git can also put two pages together without a word.** One person's statements then stand beside the other's fingerprint, and nothing says so. So whoever comes second proposes the page again in any case, after taking main in. A page given by its name alone keeps its statements and is stamped as checked. In your own branch, once main is merged into it, or, when yours was merged already, in a new one:

```bash
git -C codebases/bakery/shop-api switch main
git -C codebases/bakery/shop-api pull --ff-only
git -C codebases/bakery/shop-api switch -c mended-slot
```

```bash
./duncan knowledge-propose '{"project":"bakery-shop","pages":[{"topic":"pickup-slots"}]}'
```

After your yes, add, commit and push as above. The wrong answer below does it in the same branch.

## A wrong answer

Whoever finds it mends it the same day, as the owner of that change: a branch, the statement replaced, a pull request. If the code did not move, say in `changed` how the statement came to be wrong, without a name.

```bash
./duncan knowledge-propose '{"project":"bakery-shop","pages":[{"topic":"pickup-slots","facts":[{"says":"A pickup slot lasts twenty minutes from the start of the slot.","source":"bakery/shop-api:src/slots.ts SLOT_MINUTES","replaces":"A pickup slot lasts twenty minutes."}],"changed":"The page did not say from when the time counts."}]}'
```

Then look for the same statement on other pages:

```bash
./duncan knowledge-search '{"project":"bakery-shop","query":"pickup slot minutes"}'
```

```bash
git -C codebases/bakery/shop-api add src docs/project
git -C codebases/bakery/shop-api commit -m "Mend the page on pickup slots"
git -C codebases/bakery/shop-api push -u origin mended-slot
```

## When a page counts as checked

A shared page keeps a fingerprint of the files and folders it names, as they were when it was proposed. It counts as checked while the main branch holds the same content, however it got there: merged, squashed, replayed or moved by hand. `find` and the console say when that is no longer so. This lists all pages:

```bash
./duncan knowledge-drift '{"project":"bakery-shop"}'
```

What it cannot see:

- code the page does not name, and what a link inside a named folder leads to
- a statement altered by hand while its code stays
- two pages put together, by hand or by git without a word
- somebody who writes a new fingerprint by hand
- whether the author read the code, since it says only what the code was

## Other limits

- **A statement shaped by a private note.** Your assistant reads your notes too, and can word a statement from one. No program sees that. It is held by the owner's eye alone: read each line before your yes.
- **Nothing protects from a participant who means harm.** The pages are trusted as the code is, by who may write to the repository.
- **A sparse checkout.** A new file you lay outside the part you checked out, in a folder a page names, leaves git unable to name the files. Duncan then proposes nothing and says to look for such files.
- **A very long line** on a page, in the index or in a decision makes a command slow: hundreds of links in one line that lead nowhere hold `validate` for many seconds, and so can a line of a hundred thousand characters. Keep lines short.
- **What the question does not show** is refused on a page. A decision is different. At carrying the question names, by line, its comments, fields at the top, link definitions that nothing uses, titles of links and elements hidden by an attribute or their style. It does not find every way of hiding, such as text in the colour of the page, very small or moved out of sight, a class of a stylesheet, or a tag written to mislead. So read the file. These are named at carrying only, and later nobody is asked about decisions.

## The copy for colleagues

Colleagues without access to the code read a copy of `docs/project/` in a small repository of its own that nobody edits. The keeper makes it, after a change was merged. Once:

```bash
git clone <copy-address> ../bakery-pages
```

Then each time, these lines take the merged pages, and nothing but `docs/project/`. Paste the block whole. The pages are unpacked into a new folder first, and the copy is emptied only when they are there and `../bakery-pages` is the top folder of the clone of your copy's address. If git writes that address another way than you typed it, use the one `git -C ../bakery-pages remote get-url origin` prints.

```bash
git -C codebases/bakery/shop-api fetch origin &&
new=$(mktemp -d) &&
git -C codebases/bakery/shop-api archive origin/main:docs/project | tar -x -C "$new" &&
test -n "$(ls "$new")" &&
test -z "$(git -C ../bakery-pages rev-parse --show-prefix)" &&
test "$(git -C ../bakery-pages remote get-url origin)" = "<copy-address>" &&
git -C ../bakery-pages rm -r -q --ignore-unmatch . &&
cp -R "$new"/. ../bakery-pages/
```

If it stops, the copy holds what it held: mend what it names and paste it again. Only when the last line fails, on a full disk for example, is the copy empty or half filled. Git still has what it held, and pasting the block again fills it. Then write the first page, with the day it was copied:

```bash
test "$(git -C ../bakery-pages remote get-url origin)" = "<copy-address>" &&
cat > ../bakery-pages/README.md <<EOF
# Bakery shop: what is known

Short pages on how the project works and what was decided, copied from beside its code. Nobody edits them here.

- [The index of the pages](knowledge/INDEX.md)
- Where to ask: the team's channel.
- Copied on $(date +%F).
- A page says when it was checked, not whether the code has moved since.
EOF
```

If either block stopped, leave this one out.

```bash
git -C ../bakery-pages add -A
git -C ../bakery-pages commit -m "Copy of the pages"
git -C ../bakery-pages push origin HEAD:main
```

If the commit says there is nothing to commit, the pages have not changed since the last copy.

**Access on Azure DevOps.** A colleague needs at least Basic access, with read on the copy repository and none on the code. The free Stakeholder kind opens neither a repository nor a wiki made from one. Developers read and contribute to the code repository; only the keeper writes to the copy. People who leave are taken out of both.

On the first day, have one colleague open one page and one decision with their own account, and see that they cannot open the code. A page's first statements should answer a question without the code.

## The keeper

One developer. Before a release of the project the keeper runs the list above and has each stale page checked and proposed again, and copies the pages for the colleagues. The keeper approves nothing and holds nothing up.

## How to leave

The pages are copied from your clone as it lies. So first go to the main branch and pull, with the two lines under [the second developer](#the-first-day).

```bash
./duncan knowledge-place '{"project":"bakery-shop","to":"workspace"}'
```

It refuses while the main branch, as last fetched, holds a page, index or decision that your clone lacks or has otherwise, and names them. If you want your clone's pages all the same, add `"asItIs":true`; the question then says what stays behind. It says nothing when git could not tell what the main branch holds. After its `keep` line the pages and decisions are copied back into your workspace and the line is taken out. The repository is not touched, since the others go on using it. If the clone is gone, add `"withoutPages":true`, which only takes the line out. The pages in the repository read as plain text without Duncan. Removing the folder there is a pull request of the team's.
