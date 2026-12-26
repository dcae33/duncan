# Room to grow

A project's records grow for years, and a session should have to read only a little of them. A project that has a page of now keeps each kind of record in its own place, and code holds the size of the places a session reads.

## The places

| File | Holds | Limit |
|---|---|---|
| `now.md` | where the work stands, what comes next, what waits for you, and what must not be done; written over, never added to | 6,000 characters |
| `todos.md` | open items alone, each one or two lines with a link, the one chosen last first | 12,000 characters and 50 open items |
| `later.md` | ideas for later, which no session reads unasked | none |
| `history/YYYY-MM.md` | what happened, one file for each month | none |
| `summary.md` | the latest closings | 20,000 characters |

The limits hold only where the project has `now.md`. A project without it is as before. Characters are counted, not bytes: an accented letter and a line end of two signs count once, an emoji built of several parts counts as several.

A project may set its own limits in `state/meta.yaml`, none above twice the usual:

```yaml
limits:
  now: 5000
  todos: 10000
  openItems: 40
  summary: 15000
```

## What the code does

- A save by a file tool that would take a file over its limit is refused before it is written. The refusal says what to move. An edit can then be made again as it was; a write of the whole file is made again from the file as it is then, without what was moved. A save that makes the file smaller always passes.
- After a shell step that may write, the files with a limit of every project with `now.md` are measured, whatever the line named, and one that grew past its limit is told. The start of a session names a file that is over, and gives the page whole where it has the room.
- `history-move` moves headings and items word for word into the month they belong to. It adds to the end of the month first, reads it back, and only then takes the pieces out. It never writes a month over. If it is stopped, the next move finishes it. The moved text is not rewritten, so a relative link inside it does not lead from `history/` as it did before.
- At the close of a plan, the oldest closings leave `summary.md` until it fits. A closing is what a close writes: `### name` and next `**Completed**`, with all up to the next closing or the next heading of the first or second level (`#`, `##`). What you write under such a heading stays in `summary.md`. It does not fit where the text above the first closing, or the entry just written, is too large by itself; the close says so.
- `find` searches the history and the later ideas, and puts what is true now before them.

## The first move of a project

An agent makes the plan of the move, and you decide it. Before the yes, nothing is written into the project.

1. The records are committed, so that everything can be brought back.
2. The agent lists every open item of `todos.md`, the open words outside of boxes too, and gives each one of four judgements:
   - **open**: it stays in `todos.md`;
   - **later**: it goes to `later.md`;
   - **done**: with the place that shows it;
   - **given up**: with the reason.
3. An item is judged done only when a record or the code shows it, read at that moment. A memory of having done it, or a ticked plan that does not name it, is not enough.
4. The agent writes the new `now.md`, `todos.md` and `later.md` into a scratch folder.
5. You see first how many items got each judgement, then the items the agent was not sure of, in small groups, then the full list. A word on a single item changes it.
6. On your yes, the old sections move with `history-move`, and the new files are written. `history-move` without a list shows what could move and marks the sections that wait for something.
7. The move is checked: every line of the old files stands in the new ones.

Ask a few questions about the past before the move and again after it, to see that they are still answered.
