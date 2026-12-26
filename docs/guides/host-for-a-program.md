# Let a program of your own run the console's sessions

A script of yours on the same machine can start the console's agent sessions, follow them, answer what they ask and stop them. The console then answers that program and nobody else: every address asks for a pass, which the program reads from a file. This guide says how to turn it on, how to make the pass, what every address takes and answers, what the number of this surface promises and what none of it holds against. What a session is and what it may write is said in [`host-sessions.md`](host-sessions.md). "Host" below is the running console.

A session is one conversation with the agent. It goes in runs: a start, a question, a message and the word to go on each lead to one run. A question is a session that only reads. A script first reads `GET /host/surface` to see that the host is the one it was written for ([What the number promises](#what-the-number-promises)), then starts sessions and follows them ([A session from start to end](#a-session-from-start-to-end)). [An example](#an-example) is at the end.

## Turn it on

Add one entry to `config.json` at the root of the install, with the full path of the pass file:

```json
{
  "hostProgram": {
    "passFile": "/home/you/.config/duncan/program.pass"
  }
}
```

Then start the console as before: `node mcp-server/dist/cli.js serve '{}'`, in an install `./duncan serve '{}'`. It listens on this machine only, on port 7317 unless you pass `{"port": 7400}`, prints its address and prints no link, with a terminal and without. `hostProgram` and `hostNetwork` are never set together: the start then ends and says so. A browser cannot open the console while the entry is there, and no device is paired with it.

## Make the pass

The pass is one line of 32 to 512 visible ASCII characters with no space. Its file is yours alone and lies outside the install and every workspace. These lines make one, and the pass itself never appears in them, so your shell's history holds the commands and not the pass:

```sh
mkdir -p ~/.config/duncan
(umask 077 && head -c 48 /dev/urandom | base64 > ~/.config/duncan/program.pass)
chmod 600 ~/.config/duncan/program.pass
```

The host reads the file once, at its start. For a new pass, make the file anew and start the host again.

A request carries the pass in one header, `Authorization: Bearer {pass}`, and nowhere else: a pass in the address or in a cookie counts for nothing. Let your program read the file itself. A pass typed on a command line can be seen by other programs while that line runs.

A request without the pass is answered `401` with `{"error":"refused"}`, the same for every address. Such tries are counted by the hour and said in the host's output, with nothing of what was tried. They never lock the pass, since any program of the machine could otherwise stop yours.

## Names

A session or a question can be started with a name, which says whom it is for. A gateway in front of the models can be told the name on every request ([`model-setting.md`](model-setting.md#a-sessions-name-at-the-gateway)). A name is 1 to 200 characters of plain ASCII, with no control character and no space at either end, compared character for character. It is written in the session's record at the start and never changes. The body of a request is passed on unread, so what a gateway takes from the body is not held to the name. LiteLLM takes tags from there.

- A write takes the name in the JSON body, as `"name"`. A session that has a name is acted on only with that name: without it the answer says that the session was started for a name; with another one the answer is the one for a session that does not exist. A session with no name is acted on only without one.
- A read takes the name in its address, as `?name=`. Given one, it shows that name's sessions alone: another's session answers as one that does not exist, the list has no `hidden`, and no record says its `place` in the line. Given none, it shows everything.
- The answer to a start or a question that was given a name says no `place` either.
- A name of a wrong form is refused and never passed over. So is a name given twice in an address, and a name in the address of a write. An entry of a query that a read does not know, such as `Name`, is refused too, so a misspelt name never answers for all.
- In an address, `+` reads as a space: send a `+` that belongs to the name as `%2B`, as `encodeURIComponent` does.
- A JSON body that holds `name` twice counts the last one.

The name keeps one piece of your program's work apart from another. It keeps nothing from whoever has the pass, who reads everything by giving none. It parts the acts and reads of the addresses and not the sessions themselves: a session started for one name without a [reach](#a-reach) can read the records of another's in the install, as every session of the console without one can. A session with a reach cannot.

## A reach

A session can be started with a reach: the folders it reads and the folders it writes. It then sees those and nothing else of the install. One person's script that wants help with one project, and nothing of the other notes, starts it like this:

```json
{
  "project": "shop",
  "words": "Say what the open questions of the shop are.",
  "reach": {
    "read": ["/home/you/duncan/workspaces/main/projects/shop/knowledge"],
    "write": ["/home/you/duncan/codebases/shop"]
  }
}
```

### How it is given

- `"reach"` is `{"read"?, "write"?}`, two lists of folders by their full paths. What is written can be read too. Either list may be empty or left out. A session with `"reach": {}` has its own folder alone.
- It is given when the session is started, by `POST /api/session-start`, and never changed. A question takes none, and neither does a message. For another reach, start another session.
- At most 50 folders.
- Without `"reach"` the session is the console's usual one, which sees the whole install.
- `"project"` only tells the session which project the work is about. It opens no folder of it.
- A reach that cannot be held starts no session: the answer is `400` with the sentence that says why, and nothing is left behind.

### What can be named

- To read: a folder inside the install or a workspace of it, inside `codebases` or the scratch folder `.ai/scratch`. Not the install's root itself or a folder above it, and nothing at, in or above `assistant`, `.ai` apart from its scratch folder, the hosts' folders at the root (`.claude`, `.gemini`, `.cursor`), the engine or a folder no session reads. In a repository, a hosts' folder or what git runs (`.git`, its hooks and settings) cannot be named itself, while the repository that holds it can.
- To write: of those, a folder a session of the console writes. In a written folder the hooks, settings and remotes of git and the hosts' folders stay read-only, as for every session of the console.
- A folder is judged by its real path: a link is followed, and the real path is what the record keeps.

The folders are judged again before every run. Where one is gone, was renamed, or now leads elsewhere, the run does not start, the session's record says why in `lastEnd`, and your message waits: put the folder back and send another, or take the waiting one back. While it waits, a message with a `capUsd` is refused ([Caps and costs](#caps-and-costs)). Taking a folder away from a session is done this way, since its reach cannot be changed.

### What a session with a reach sees

The system's programs, the command line, the engine's built program and its packages, the folders of its reach, a folder of its own, its conversation, and the place where it asks you. Files of secrets in those folders read as empty. A link in a folder of the reach that leads out of it leads nowhere. It is shown nothing else: not the files at the root, not the workspaces as such, not another project, not another session's records, not your own command line folder and its settings, not the machine's registry of heavy jobs. It reaches no address of this machine, the console's among them.

None of your instruction files, settings, hooks, rules or memory is loaded for it, from the install, from a folder of the reach or from its own folder, and none of the install's hooks runs, so no guard of rules looks at its steps. With the command line's read tool it reads what lies in its reach without asking you, and with its tools that write and edit files it writes its own folder without asking. Every other step is asked about: every shell command, one that only lists or searches among them, and a write in a written folder. The command line offers such a run no search tool beside the shell, so each search for a file or a word waits for you too.

### Its own folder

The session runs in a folder of its own, `assistant/host/sessions/{id}/own`, named in the record as `reach.own`. It writes there and finds it as it left it at the next run. Read there what it left. The console never clears it away: that is for whoever started the session. With the folder gone, the next run does not start.

### What a reach does not hold

- **A link in the own folder is followed by whoever reads there from outside.** The session can make one that leads to any file of yours. A program that reads the folder should refuse links, and so should you.
- **Your subscription's credentials.** On a subscription the file the command line keeps your login in lies in the session's view, since the command line needs it. The session is denied to read it by the command line's rules: its read tool and a shell command that names the file are refused, and every other shell command waits for your answer. A command you allow can print it: `grep -R` over a folder, or `cat` with a pattern, follows a link to the file and never names it. Read a command before you allow it. A step you allow that opens or writes the file does so.
- **What the session read goes to the service of the model**, as part of its work.
- **Whoever can write into a folder of the reach can give the session words to read**, and it may act on them. Read what you allow.
- **A folder inside a written one that holds something read-only or a hidden file cannot be renamed or removed by the session**, and a move across its edge is carried out by copying.
- **A very large install.** The sandbox takes at most 1,500 mounts. A session of the console shows some folders read-only to stay within it, and a reach cannot write such a folder. A reach that would take more mounts than that is refused when a run starts and not when the session is made, so the message waits: name fewer folders, in a new session.

## Caps and costs

A start, a question, a message and the word to go on take `capUsd`, the most the one run they lead to may spend: a number of dollars, at least 0.05 and at most 1000000. Where the install's own limit is smaller, the limit holds. The cap is held between two answers of the model: the command line looks at the cost when an answer is in, and ends the run before the next step once the cap is passed. So a run can spend more than its cap by what that last answer took.

- On a subscription no cap can be held, so an act that gives one is refused. Where the model setting was changed to a subscription while a capped message waited, that message is set aside and not run: a sentence of the host in the events says so and holds its words. What waits behind it goes on. Where it was the host's own message to go on, the session stays interrupted.
- A message with a cap to an interrupted session is refused. Let the session go on first, which takes a cap of its own.
- A message with a cap is refused where a message already waits and the session has no run going and no place in the line, as after a stop or a run that did not start. The older message would run first, without this cap. Take back what waits, or send without a cap. While a run is going or the session is in the line, a capped message waits like any other.

**The record of each run** is in the session's record, as `ended`, one entry for each run that has ended: `run` (its number), `startedAt`, `endedAt`, `how` (`answered`, `stopped`, `refused`, `failed`, `cut` or `interrupted`), where there is something to say `reason`, `atCap` (`true` where it was cut for its cap) and `capUsd` (the cap it was started with, yours or the limit's), and its cost. `costUsd` is that run's own cost, and `costIs` says what it is:

| `costIs` | `costUsd` |
|---|---|
| `reported` | what the command line reported |
| `cap` | the run's cap, since the command line reported nothing, or since the program ended badly after it reported success (below) |
| `unknown` | left out: nothing was reported, and the run had no cap |
| `nothing` | `0`: no run began |

**What a reported cost is worth.** A run's cost is what the session's own program printed. A session bent on it could print another. The wall that holds is the budget on the gateway's own key. Where the program ends with an error code, or by a signal the host did not send, after a result that says success, the entry counts the larger of the reported cost and the cap. Without a cap it counts the reported cost. A run you stopped, or that the host ended, counts what was reported.

The command line reports the total of the conversation. Where a run reports a total under the one before, the count has started again, and that whole total is the run's own cost.

To count what a name spent, add `costUsd` over the `ended` entries of its sessions, and count the `unknown` ones apart. The record's own `costUsd` holds only what was reported. The sum of the entries can be higher than what was spent: the command line reports what a conversation cost since it began, so the run after one that reported nothing can report that run's cost with its own, while the earlier one is already counted at its cap. It can also be lower, where no later run reports: an `unknown` run adds nothing, and a run counted at its cap may have passed it by its last answer. Give every run a cap if you want no run left out. Records from before this have no entries for their earlier runs.

## The line

Sessions beyond the number that runs at once, `hostSessionsAtOnce`, wait in a line, the oldest first. `hostProgram` takes three more entries, each of which may be left out:

```json
{
  "hostProgram": {
    "passFile": "/home/you/.config/duncan/program.pass",
    "atOncePerName": 1,
    "waitingHoldsNoPlace": true,
    "waitingAtMost": 5
  }
}
```

- `atOncePerName`, a whole number of at least 1: the most sessions of one name that work at once. The oldest of the line whose name has room starts next. One that is passed over keeps its order. Its record has no `place` and says `"behindName": true`: another session of its name is before it. Among the others `place` counts from 1. Sessions without a name have no such limit.
- `waitingHoldsNoPlace`, `true` or `false`: a session that waits for your answer counts neither for the number at once nor for its name. It waits while a step or a question of it is held, every other step it began has ended, and the agent that asks and each agent that started it goes no further. The step that started the agent in which the held one stands does not count. A step beside it does, and so does work the command line runs in the background. An agent in the background that asks while the agent that started it goes on counts as work, until that one is held up too or has printed its result. In the command line we looked at, the first agent prints its result only when its background agents have ended, so such a session usually keeps its place. A request the host sees before the line of its step counts as work until that line comes. A step refused without being shown to you counts until its result is in. A step that only waits for a background agent counts, and so does a background command that never ends. Work the command line does not tell of, such as a program a shell command leaves running by itself, is not seen: such a session may work without holding a place.
- `waitingAtMost`, at least 1 and 5 when left out, only with `waitingHoldsNoPlace`: how many waiting sessions of one name hold no place, the sessions without a name counting together. Each waiting session keeps a process. Beyond the number a session keeps its place; the one that has waited longest beyond it takes the room when an earlier one is answered or ends.

An answered session goes on at once. For a while more sessions may then work than the settings say, and none starts until the number is right again.

## The addresses

`{id}` is a session's identifier, 32 characters from `0` to `9` and `a` to `f`. A field or an entry marked `?` may be left out.

| Read | Query | Answers |
|---|---|---|
| `GET /host/surface` | none | `{"version": 1, "parts": ["names", "reach", "caps", "costs", "line"]}` |
| `GET /host/sessions` | `name?` | `{"sessions": [record], "hidden"?: [{"folder", "reason"}]}`: `hidden` names what could not be read |
| `GET /host/sessions/{id}` | `name?` | the record |
| `GET /host/sessions/{id}/events` | `name?`, `after?` | `{"events": [{"place", "event"}], "last"}`: the events after the place `after`, and the place to ask after next |
| `GET /host/sessions/{id}/stream` | `name?`, `after?` | a stream of server-sent events: `line` with the place as its `id` and an event as its data, `state` with the record, at the start and whenever the state changes, and `ping` with `{}` |
| `GET /host/waiting` | `name?` | `{"count", "oldest"}`: how many sessions wait for their person, and the identifier of the one that has waited longest, or `null` |

Each write is a `POST` with `Content-Type: application/json`. Its address takes no query.

| Write | Body | Answers |
|---|---|---|
| `POST /api/session-start` | `{"project", "words", "modelClass"?, "capUsd"?, "name"?, "reach"?}`: `project` is a project's name or `null`, `modelClass` is `light`, `standard` or `frontier`, [`reach`](#a-reach) is `{"read"?, "write"?}`, [`capUsd`](#caps-and-costs) a sum in dollars | `{"session": record}` |
| `POST /api/session-ask` | `{"words", "capUsd"?, "name"?}`: a question, which only reads | `{"session": record}` |
| `POST /api/session-send` | `{"session", "text", "capUsd"?, "name"?}` | `{"message": {"id", "text", "at", "by"?, "capUsd"?}, "waits"}` |
| `POST /api/session-take-back` | `{"session", "message", "name"?}`: the identifier of a waiting message | `{"takenBack"}` |
| `POST /api/session-stop` | `{"session", "name"?}` | `{"stopped": true, "sentence"}`; with no run to end, `400` with the sentence |
| `POST /api/session-go-on` | `{"session", "capUsd"?, "name"?}`: for an interrupted session | `{"message", "waits"}` |
| `POST /api/session-answer-step` | `{"session", "step", "decision", "words"?, "name"?}`: `decision` is `allow` or `refuse`, and `words` go to the agent with a refusal | `{"answered", "session", "step"}` |
| `POST /api/session-answer-question` | `{"session", "step", "decision": "answer", "answers", "name"?}` or `{"session", "step", "decision": "refuse", "words"?, "name"?}`: `answers` holds for each question `{"choices": [labels]}` or `{"words"}` | `{"answered", "session", "step"}` |

## A session from start to end

Start one with `POST /api/session-start`, or ask a question with `POST /api/session-ask`. The answer holds the record, with the session's `id`. A record's `state` says what to do next:

| `state` | What it means | What you can do |
|---|---|---|
| `running` | a run is going | follow it; `POST /api/session-stop` ends the run |
| `waiting-turn` | it waits in [the line](#the-line) | wait, or stop it |
| `waiting-for-person` | a step or a question is held | answer what is in `held` |
| `interrupted` | the host ended while the run was going | `POST /api/session-go-on` |
| `done` | no run is going | send the next message |

A run is over when `ended` holds its number; `lastEnd` says how the last one went.

**To follow a session**, read its stream. A line that begins with a colon is a comment. The stream does not end when a run does, so close it when you have what you came for. Keep the `id` of the last `line`: after a lost connection, ask again with that number as `after`, and nothing is missed or given twice. A `state` can arrive before the last lines of the run, so read `GET /host/sessions/{id}/events` once more, from your place, after a run is over.

**To answer**, take an entry of `held` and give its `id` as `step`. Where `tool` is `AskUserQuestion`, it is a question: use `POST /api/session-answer-question`, and give `answers` as an object with one entry for each question, under the question's own text, as in `{"Which form?": {"choices": ["Short"]}}`. For every other tool use `POST /api/session-answer-step`.

**A message** sent while a run is going waits, and `waits` says so. It runs after that run. Until then `POST /api/session-take-back` takes it back.

**The record** of a session holds `format`, `id`, `project`, `firstWords`, `state`, `startedAt`, `changedAt`, `conversation`, `waiting` (the messages not yet run), `runs`, [`ended`](#caps-and-costs), `tokens` (`input`, `output`, `cacheRead`, `cacheCreation`) and `costUsd`, and, only where there is something to say, `kind` (`question`), `name`, `reach` (`read`, `write` and `own`, by their real paths), `device`, `modelClass`, `conversationNote`, `conversationCostUsd`, `uncountedUsd`, `place`, `behindName`, `lastEnd` (`how`, `at`, `reason`), `lastLine`, `running`, `held`, `waited` and `lostConnection`. `running` and `uncountedUsd` are the host's own and say nothing to rely on. `device` is never written for a session a program started.

**What a session asks** is in `held`: each entry has `id`, `tool`, `input`, `at`, `run` and, for a question, `questions` (`question`, `header`, `options` with `label` and `description`, `multiSelect`). The `id` is the `step` of an answer. `answered` holds `format`, `id`, `at`, `decision` and, by the decision, `input`, `words`, or `questions` and `answers`.

**An event** is `{"run", "at", "line"}`, a line the command line printed, as a text of JSON, or `{"run", "at", "host"}`, a sentence of the host. What the command line prints is its own and is not promised.

## Refusals

| Status | Body | When |
|---|---|---|
| `400` | `{"error"}` | the request is not of the form, or the host will not do it, in words |
| `401` | `{"error": "refused"}` | no pass, or a wrong one, or a request sent under another host's name than this machine's own |
| `403` | `{"error"}` | a write not sent as JSON, or sent by a page of another site |
| `400` | `Bad request`, as plain text | the address cannot be read |
| `404` | `Session not found`, as plain text | a read of a session that is not there, or is another name's |
| `404` | `Not found`, as plain text | a read of an address that does not exist |
| `404` | `{"error"}` | a write to an address that does not exist |
| `405` | `{"error"}` or `Method Not Allowed` as plain text | a write's address asked with another method than `POST`, or another address with another than `GET` |
| `413` | `{"error"}` | a body of more than 1 MiB |
| `500` | `{"error"}` for a write, plain text that begins `Render error:` for a read | a fault of the host |
| `400`, `431` | none | a new connection's request cannot be read, or its head is larger than 16 KiB |

A request that arrives too slowly is ended without an answer: the head of a new connection has 5 seconds and a later one 10, and a whole request has 30. Up to 512 connections that have not yet shown the pass are held, so open no more than that at once. A connection opened ahead, with no request sent within 5 seconds, is ended and counted as a try without the pass. On a connection that has already shown the pass, a request that cannot be read ends it without an answer too.

## What the number promises

`GET /host/surface` tells a whole number and the parts offered: `names` ([Names](#names)), `reach` ([A reach](#a-reach)), `caps` and `costs` ([Caps and costs](#caps-and-costs)) and `line` ([The line](#the-line)). The number is raised when something here is taken away, renamed, given another meaning or newly required. What is added raises nothing: a new part joins the list, and an answer may gain a field or the surface an address. Read the number when your program starts and stop if it is not the one you wrote for, or if a part you use is missing. Pass over a field you do not know.

The pages of the console, such as `/` and `/sessions/{id}`, are no part of this surface and change as the console does.

## If you take the setting out

The sessions your program started stay, and they are yours in your own console: you open it by its link or a paired device, and its pages work on a named session as on any other. An act needs no name there. An act or a read that does give a name is still refused when the name is wrong, and no start takes a name. A session with a reach keeps it. A console of an earlier release does not list a session that has a name, a reach or has held a message with a cap: their records have a newer `format`.

## What this does not hold against

- **The account the host runs under.** Every program of that account can read the pass file and the files of the sessions, and can do without this surface altogether.
- **The administrator of the machine**, who can open any file on it.
- **Your own sessions reading each other.** A name parts the acts and reads of the addresses and not the sessions themselves: a session started for one name without a reach can read the records of another's in the install, as every session of the console without one can, a question among them, and the own folder of a session with a reach is one of those records. Where that must not happen, start every session with a reach and ask no question.

The pass holds off whatever does not have it: the other accounts of the machine, and a program that knows the address alone.

## An example

A script that starts a session for itself, shows what it does for half a minute and stops it if it is still going. Save it as `my-script.mjs` and run `node my-script.mjs "what you want"`.

```js
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const address = process.env.DUNCAN_ADDRESS ?? "http://127.0.0.1:7317";
const passFile = process.env.DUNCAN_PASS_FILE ?? join(homedir(), ".config", "duncan", "program.pass");
const pass = readFileSync(passFile, "utf-8").trim();
const looks = Number(process.env.DUNCAN_LOOKS ?? 30);
const name = "my-script";

async function ask(path, body) {
  const answer = await fetch(`${address}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${pass}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await answer.text();
  if (!answer.ok) throw new Error(`${path} answered ${answer.status}: ${text}`);
  return JSON.parse(text);
}

const surface = await ask("/host/surface");
if (surface.version !== 1) throw new Error(`This script was written for number 1, and the host answers ${surface.version}.`);

const words = process.argv[2] ?? "Say in three lines what this install holds.";
const { session } = await ask("/api/session-start", { project: null, words, name });
console.log(`Started ${session.id}`);

const query = `name=${encodeURIComponent(name)}`;
let state = session.state;
let after = 0;
for (let look = 0; look < looks && (state === "running" || state === "waiting-turn"); look += 1) {
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const read = await ask(`/host/sessions/${session.id}/events?${query}&after=${after}`);
  for (const { event } of read.events) console.log(event.host ?? event.line);
  after = read.last;
  ({ state } = await ask(`/host/sessions/${session.id}?${query}`));
}

if (state === "running" || state === "waiting-turn" || state === "waiting-for-person") {
  const { sentence } = await ask("/api/session-stop", { session: session.id, name });
  console.log(sentence);
} else {
  console.log(`Ended as ${state}.`);
}
```
