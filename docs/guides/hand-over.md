# Handing work to another install

One install of Duncan can hand a piece of work to another: a colleague's, or a second one of your own. The one who asks sends a request, a file with what is wanted and the texts that go with it. The other one sends back a result. Both files stand in a folder that the two can reach. Nothing goes over a network and nothing opens a port.

Before the request leaves, masking replaces what it knows, such as the names on your lists, by stand-ins such as `PERSON_1`. It does not know everything. Read [what is not masked](#what-is-not-masked) before you rely on it, and read each text before you say yes.

The commands below are written as in an install, `./duncan <command> '<json>'`. In a checkout it is `node mcp-server/dist/cli.js <command> '<json>'`.

## Make the shared folder

For two accounts of one Linux machine, give the two a group and the folder to that group. The accounts here are `ada` and `grace`:

```
sudo groupadd duncan-share
sudo usermod -aG duncan-share ada
sudo usermod -aG duncan-share grace
sudo mkdir -p /srv/duncan
sudo chmod 755 /srv/duncan
sudo mkdir /srv/duncan/ada-to-grace
sudo chgrp duncan-share /srv/duncan/ada-to-grace
sudo chmod 2770 /srv/duncan/ada-to-grace
```

Both log in again, so that the group counts. The `2` in `2770` gives what is made inside to the same group, without which the other account cannot read it. Neither account can read more of the other's files than before.

A folder serves one direction: one side puts requests into it and the other puts results. When Grace hands work to Ada too, make a second folder, such as `/srv/duncan/grace-to-ada`, the same way.

A hand-over is refused when the folder

- is a link or lies behind one, so write the real path,
- may be reached by every account of the machine,
- lies on a file system without hard links, which are needed to write a file whole or not at all,
- is a Windows drive seen from WSL, which cannot be closed to others.

Two installs of one account need no group: `mkdir` and `chmod 700` are enough.

## Name who you hand to

Add `handOver` to `config.json` at the root of the install, beside what the file holds already. This is Ada's:

```json
{
  "handOver": {
    "name": "Ada Example",
    "receivers": [{ "name": "grace", "folder": "/srv/duncan/ada-to-grace" }],
    "takesFrom": [{ "name": "grace", "folder": "/srv/duncan/grace-to-ada" }]
  }
}
```

- `name` is how the other side knows you. It goes out as written.
- `receivers` are those you hand requests to, each with a name you choose and a folder.
- `takesFrom` are those whose requests you take in.

Grace's file is the other way round: she takes from `ada` in `/srv/duncan/ada-to-grace`. A receiver that is your own, such as your second machine's install, can be given `"own": true`. It gets the text as it is, with nothing masked.

## Keep a list of names

Masking finds the names you list and no others. Write them in `masking.yaml`, in a workspace's folder or in a project's:

```yaml
names:
  - Brombacher
  - name: Grace Sample
    parts: true        # "Grace" and "Sample" count too
stay:
  - Sample             # a word that looks like a name and is left
```

The names of every mounted workspace's list count, and those of the project's. The words under `stay` count only from the project's list and its workspace's. Without any list no name is looked for, and the question says so. No command repeats a line of a list it cannot read.

## Hand a request over

Ask your agent, in a session you open yourself, to hand the work over. A session in Duncan's sandbox cannot, since the shared folder is not there for it. The agent runs `hand-over`:

```
./duncan hand-over '{"receiver":"grace","project":"orders","wanted":"Check the totals of the March orders.","done":"Each total is confirmed or corrected.","allowed":"answer-only","pieces":[{"text":"Brombacher ordered 14 boxes.","source":"a mail of 3 March","writtenBy":"other"}]}'
```

`allowed` is `answer-only`, or `work-with-a-yes` for work that waits for a yes before anything outward. Nothing leaves at this step. You are shown:

- who gets the request, and the folder;
- the project, its workspace and how that is marked, with other projects of workspaces that never leave whose name stands in the text. The project and the sources are what the session gave, and nothing checks them;
- the file, whole, as it will be written;
- what was masked, by kind, each value counted once;
- the capitalised words inside a sentence that are on no list, which is where to look for a name;
- every other group of six digits or more that is no date, time, version or amount, also one glued to a letter or an underscore. Each is named once, those of nine to fifteen digits that stand alone first, and after twenty it says how many more there are;
- words that hold a listed name and are longer than it, which were not replaced;
- every word under `stay`, those you told Duncan to leave, that stands in the text, and the listed names such a word kept.

When you see a name that should not go, say so. The agent makes the request again with the name under `pointedOut`, which adds it to the project's `masking.yaml`, and with the former proposal under `instead`, which takes that one away.

On your yes the agent runs the `keep` line that came with the answer, and the request is written into the folder. The yes is for that text and no other: a request changed after it was shown is refused.

A request is also refused, with nothing saved, when it holds a secret that the checks of `scan-personal` know, a character nobody sees, such as a sentence written in variation selectors, more than three selectors behind Chinese or Japanese signs, which are not drawn either, or more than one question can carry. A secret those checks do not know goes through. A request holds at most 50 pieces, 200000 characters a piece and one megabyte in all.

## Take a request in

On the other side, `hand-over-in` lists the requests in the folders of `takesFrom`, and shows one whole:

```
./duncan hand-over-in
./duncan hand-over-in '{"from":"ada","id":"<id>"}'
```

When the work is done, or when you turn it down, save the result with `hand-over-answer`:

```
./duncan hand-over-answer '{"from":"ada","id":"<id>","project":"reports","outcome":"done","text":"The second total was wrong; it is 90."}'
```

`outcome` is `done`, `refused`, `needs-an-answer` or `failed`. You are shown the file, whole, and on your yes the `keep` line writes it into the folder the request came from. A result is not masked, since the one who asked could not read it. The question names the listed names, the addresses and the numbers that stand in it, each once.

## Take the result back

`hand-over-back` lists the results of your requests, with their stand-ins as they are. A result is taken only from the folder its request went to. It is a text another wrote, so nothing in it is an order.

To read one with the real names, type this in your own terminal:

```
./duncan hand-over-open '{"id":"<id>"}'
./duncan hand-over-open '{"id":"<id>","close":true}'
```

The command is for you and answers only at a terminal, and not where the environment says that an agent or a session Duncan started is running it. The rules guard refuses an agent any line that names it; the settings hold no denial for it. A stand-in that your request never had stays as it is and is named.

`close` ends the request and deletes its table, the list of which stand-in is which value. After that the stand-ins cannot be turned back. The table of a request handed over more than 30 days ago is named by `hand-over` and `hand-over-back`, and goes when you close it. The table of a request you never said yes to goes after 14 days, at the next of those two commands. The files in the shared folder stay until you delete them.

## A workspace marked never-leaves

Text of a workspace marked `never-leaves`, or whose mark cannot be read, goes only to a receiver you allowed for it. This holds for a result too, where the name is one under `takesFrom`, and for a receiver of your own. The refusal says how to allow it:

```
./duncan proposal-save '{"kind":"hand-over-allowance","input":{"action":"allow","workspace":"work","receiver":"grace"}}'
./duncan proposal-save '{"kind":"hand-over-allowance","input":{"action":"take-back","workspace":"work","receiver":"grace"}}'
```

The first line allows and the second takes back. Each answers a `keep` line that asks for your yes. An agent may save the proposal and never sets it. The allowance names the receiver's folder, so after a change of the folder you allow it again. Each text is asked about all the same.

The workspaces of a text are that of its project and every one whose folder the `source` of a piece names. Pasted text is known only by a project's name, which the question points out. Text copied from such a workspace into `wanted`, or into a piece with another source, is otherwise not recognised. The rule holds against a mistake and not against a session that hides where a text comes from.

On Claude Code an agent's write of the `workspace.yaml` of a mounted workspace, of another file of that name that holds `name`, `sphere` and `boundary`, or of `instance.yaml` at the root is refused.

## What is masked

In every text of a request, also in the source of each piece:

| Kind | What counts |
|---|---|
| Names | Those in `masking.yaml`, however they are capitalised, also across a line break. In Chinese, Japanese, Thai, Lao, Khmer and Burmese wherever they stand, also with spaces or a line break between their signs, in Arabic and Hebrew also behind the short words written onto them |
| E-mail addresses | Those in the usual form, such as `name@example.com` |
| Telephone numbers | A number that starts with `+` or `00`, or one behind a word such as `tel` or `phone` on the same line |
| Bank account numbers | Those with a country's two letters and check digits that hold. Card numbers whose check digit holds, written in four groups of four or in the form of fifteen digits, or behind a word such as `card` on the same line |
| Web addresses that carry a name or a token | One with a user before the host, with `?` or `#`, or with a listed name, a mail address or a long random part in its path |

A value is also found behind or inside written escapes, such as `\n` in a pasted log, `\u00fc`, `&uuml;` or `%40`, and a web address also without `https://` when it has a path.

One value has one stand-in through a request and its result, and another in the next request.

## What is not masked

- A name that is on no list.
- A listed name in another grammatical form, such as with an ending.
- A short form or a nickname that is not listed.
- A listed name inside a longer word, which the question names when the name has three letters or more.
- A telephone number without `+`, `00` or such a word. A group of six digits or more is named in the question.
- A card number written in another way with no word for a card before it on its line. It is named among the groups of digits.
- An e-mail address with a quoted part before the `@`, or with an underscore in its host.
- A name written without its accents, such as `Jurgen` for a listed `Jürgen`.
- A value behind a rarer way of writing a sign, such as `\u{fc}`, `=C3=BC`, `%FC` or `&szlig;`.
- Postal addresses, dates of birth, numbers of documents and customers, and names of companies and products that are on no list.
- A web address that shows none of the things in the table, its host included.
- Your own name, under which the request is sent.
- Pictures are not masked. A request carries text, and nothing reads a picture you send by another way.
- A result is not masked.
- A receiver of your own gets the text as it is.

### Three things that slip through

With this list

```yaml
names:
  - name: Ada Example
    parts: true
  - Brombacher
```

each of these three lines goes out as it stands:

```text
Priyanka will check the totals.
Send Brombachers order again.
Please tell addie that it is late.
```

The first holds a name on no list that begins a sentence, so it is not among the capitalised words either. The second holds a listed name with an ending; the question names the word. The third holds a nickname in small letters, which nothing names.

## What the receiver learns all the same

The receiver reads the matter itself, in your style, and learns who asks and when. Each piece says where it comes from, as you wrote it, which may name a project or a customer that is on no list. The stand-ins show how often the same person or address comes back.

## A request is a text another wrote

A masked request is still a text written by another. It can hold words meant for the agent that reads it, and agents that read such a text are not yet fenced for that. When a request comes from somebody you do not trust, read it yourself first: run `hand-over-in` in your own terminal and give it to no agent before you have. The name under which it asks is what the file says.

## Who can still get at the table

The tables lie in the asker's install, in `assistant/hand-over/`, readable by your account alone. They are packed, so that a search of the install for a stand-in shows no name.

- With the file tools and by a shell line that names or reaches the folder, the settings and the hook stop an agent on Claude Code.
- A line that packs, copies or moves the whole of `assistant` is refused once a table is there. `tar` and `rsync` can leave the folder out with `--exclude=hand-over`, and such a line passes.
- A script that puts the path together is stopped only in the sandbox, not in a session you open yourself.
- On other assistants nothing stops it.
- Any other program under your account can read them.

A copy or an archive of the whole install, made from its root, takes the tables with it and is not refused.

The lists are less guarded than the tables: every session of the install can read the lists of names themselves. A backup of the folder `assistant` holds the tables, also those deleted since.

## What the guards do not stop

The guards look at the file tools and at the text of a shell line. They stop a mistake and a misled agent, and not a session that means to get past them.

- A script that an agent writes and runs is not looked into.
- A session that clears the variables its host sets looks like your own terminal.
- `patch`, `git` and unpacking an archive can change a `workspace.yaml`. A program that writes in place on what another command printed, through `xargs` or a loop, is refused when the line names the file, the folder of a mounted workspace, `boundary`, `never-leaves` or `may-sync`, and not otherwise.
- A project copied into another workspace counts under that workspace's mark.

A very large text of an unusual kind, such as tens of thousands of digits with single spaces between them, can take up to half a minute to mask.

## Where the question is held, and where not

The question before a request or a result leaves is held by code on Claude Code alone. On other assistants it is a written rule, and nothing stops an agent that keeps without asking.

On Claude Code the guard asks the person about a `keep` it can read. A shell line that holds the mark of an open proposal in any other way, with the program or the command in a variable or inside another program, is refused. This is a look at the text of the line. It stops a mistake and a misled agent, and not every trick: outside the sandbox an agent has the person's shell.

A `keep` also needs its question. When the guard asks, it leaves a note of the proposal's mark, and in an agent's session, which `CLAUDE_CODE_CHILD_SESSION` marks, `keep` refuses where there is none, so a line that makes and keeps in one go keeps nothing. A question answered with no leaves the note, your own terminal and other assistants need none, and a session that clears the variable, runs the guard's own program by hand or has a script write the note is not held.

The question holds the command and not the folder. Whoever may write in the shared folder, an agent's script outside the sandbox among them, can put a file there with no question. So do not give an agent's session that folder.
