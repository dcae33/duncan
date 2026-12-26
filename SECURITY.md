# Security and responsible use

Duncan runs on your machine, under your user, and helps AI agents work on your files. This page says what it protects, where that ends, what is yours to look after, and how to report a flaw. It explains and does not replace the licence: where the two differ, the [licence](LICENSE) decides.

## In short

- Duncan's checks stop mistakes. They do not stop a person, or a program, set on getting round them.
- Your secrets, your machine, your accounts and what you let an agent do are yours to look after.
- Duncan is open source and you may change it. Once you turn a protection off or change the code, what this page and the guides say may no longer hold on your copy.
- Duncan comes as it is, without warranty.

## What Duncan protects

| What | How far it goes | Guide |
|---|---|---|
| Files with secrets | On Claude Code, an agent is refused them by its settings, and a shell command that names one is refused; on other assistants nothing refuses it. A script that opens such a file by itself is stopped only in a session Duncan starts in its sandbox, and the settings do not reach a session started inside a project folder | [Secrets and checks](docs/guides/secrets-and-checks.md) |
| Git and your memory | An agent is refused a commit, a push and whatever loses work, and changes the memory only on your yes. This is held by code on Claude Code; on other assistants it is a written rule and nothing checks it | [Rules](docs/guides/rules.md) |
| Text you hand to another install | E-mail addresses, telephone numbers, account numbers, web addresses that carry a name or a token and the names you listed are masked before a request leaves for an install that is not your own. A name on no list, or in another form, stays, pictures are not looked at and results are not masked. It leaves on your yes to the whole text, a question held by code on Claude Code alone, and whoever may write in the shared folder needs no question. The tables from stand-ins to names are refused to an agent on Claude Code by the settings and the hook, and the command that prints the names by the rules guard. A script that puts the path together is stopped only in the sandbox, and on other assistants nothing refuses any of this | [Handing work over](docs/guides/hand-over.md) |
| Sessions Duncan starts | They run in a sandbox that shows them only the folders their work needs, on Linux only | [The sandbox](docs/guides/sandbox.md) |
| Spending on a key or a gateway | A limit that only you can raise, for the sessions Duncan starts | [The model setting](docs/guides/model-setting.md) |

A session you open yourself runs with your own rights and outside the sandbox. Each guide has a part on what it does not cover. Read those before you rely on one of these.

The console listens on your machine only. If you set `hostNetwork`, it also answers devices on your home network, over TLS and only to devices you paired; whoever is paired can start sessions that write your files. What that holds against and what not is in [`docs/guides/home-network.md`](docs/guides/home-network.md). If you set `hostProgram`, it answers only a program that has the pass from your file, on this machine; what that holds against and what not is in [`docs/guides/host-for-a-program.md`](docs/guides/host-for-a-program.md).

Where two people share a machine, each needs an account of the operating system with an install of its own. Whoever administers the machine can open any folder on it. Every account can see the command lines of running programs, which hold paths and the commands an agent runs. On WSL the accounts hold against mistakes and not against a person with a terminal. See [Two people on one machine](docs/guides/home-network.md#two-people-on-one-machine).

## What leaves your machine

Duncan sends nothing to its author and has no service of its own. What an agent reads can be sent to the model service you chose, as part of its work, and that service's terms apply to it. Duncan decides what some sessions can read. It cannot decide what a model service does with what it is sent.

## What is yours to look after

- **Your secrets.** Keep passwords, keys and tokens out of the folders an agent works in where you can. Give an agent a key with as few rights as the work needs. If a secret may have been read or sent, replace it.
- **What you approve.** Read a question before you say yes. What an agent does with your yes is done in your name.
- **Your accounts and their cost.** Follow the terms of the model service you use, and set a limit there too. Duncan does not see what the sessions you open yourself cost.
- **Other people's code and data.** Before an agent reads it, make sure you may share it with the model service. That includes your employer's code and anybody's personal data.
- **Copies.** Keep a backup of what you cannot lose. An agent can be wrong, and so can a check.
- **The result.** Review what an agent wrote before you use it, above all where a fault could harm somebody.

## If you change the protections

You can turn a rule off, take a file off the list of secrets, allow more in the settings, pass a hook by, or change the code. It is your copy and the licence lets you. Duncan does not recommend it, and you take on what follows:

- what was held before may now happen without a question, in every session on that install;
- a guide describes the published version and not yours;
- if you pass your version on, say that you changed it, as the licence asks, so that nobody takes its behaviour for the published one's.

Before you do, look whether a narrower way gives you what you need, such as one rule off in place of all.

## No warranty

Duncan is provided as it is, without warranty of any kind, and its author and contributors are not liable for damage from using it, as far as the law allows. The exact words are in sections 7 and 8 of the [licence](LICENSE).

## Report a flaw

A flaw is a way round a protection on an unchanged, published version that the guides do not already name. Please do not write its details in a public issue. Use "Report a vulnerability" on the Security tab of the [repository](https://github.com/dcae33/duncan/security), which only the maintainer reads. Say which version, what you did and what happened, and leave every real secret out of the report.

Duncan is maintained by one person, so no time for an answer is promised. Fixes go into the next release; older versions get none.
