# The model setting

Every model session Duncan starts (the night shift's compaction, a benchmark round, the memory recall eval) takes its models from one setting of the install. This guide says what the three places a session can sign in are, how to set up each, what to do at the vendor so that money cannot run away, how the spending limit works and who may change it, and what none of it can stop.

Nothing here changes an install that keeps the subscription. With no setting, every session signs in as it always did.

## The three places

| Sign-in | Meant for | What pays | What decides how much a night may run |
|---|---|---|---|
| `subscription` | A laptop where you are signed in to the Claude CLI yourself | Your plan, so a job uses part of your usage windows | The plan's usage figures: the five-hour and weekly windows |
| `key` | A machine of its own, or a team's, with a key from the vendor | Money, per use, on the key's account | The spending limit |
| `gateway` | A company's proxy in front of the models (LiteLLM, for example) | The gateway's account for your key | The key's budget at the gateway where it can be read, and the spending limit where you set amounts |

The subscription is the default and needs no setup. Duncan neither reads nor stores its sign-in: the first session is the test.

## Two people on one machine

Each install has its own model setting, sign-in and spending limit, and nothing of them passes from one install to another. Each person signs in in their own account with their own subscription, which is one person's own by the vendor's terms, or names a key of their own. The vendor's variable for a long-lived sign-in (`CLAUDE_CODE_OAUTH_TOKEN`) is not given to a session in the sandbox, so it is no sign-in for one. [Two people on one machine](home-network.md#two-people-on-one-machine) has the rest.

## Setting up

All three are set with `models-setup`. It checks what you give it, tries the credential by asking the service for its list of models (this runs no model and costs nothing), and writes the setting only if the test passes. Run `models-status` before and after to see the result.

```
node mcp-server/dist/cli.js models-status '{}'
```

It shows, one line each, the sign-in, the address, whether the credential is in place, the model names, a hold if there is one, and the names of variables in your shell that a session will not be given. It never shows the credential.

### The subscription

Nothing to do. To go back to it from another sign-in:

```
node mcp-server/dist/cli.js models-setup '{"signIn":"subscription"}'
```

### A key

1. At the vendor, make the key as the next section says.
2. Put the key alone, on one line, in a file outside this install and outside every workspace, for example `/home/me/secrets/duncan-key`. Make it yours alone: `chmod 600 /home/me/secrets/duncan-key`. A file inside the install, one that others can read or write, an empty one or one with more than one line is refused, and the refusal names the file and never its content.
3. Never paste the key into a conversation with an assistant, and do not let one ask you for it. Only the path goes in the command.
4. Run:

```
node mcp-server/dist/cli.js models-setup '{"signIn":"key","credentialFile":"/home/me/secrets/duncan-key"}'
```

5. Set the spending limit (below). Until you do, no session starts on a key.

### A gateway

1. Get from whoever runs the gateway its address, a key for you, and whether the key goes in a bearer header (`bearer`) or an `x-api-key` header (`api-key`).
2. Put the key in a file as for a key.
3. Run the command with the address. The address is shown back to you first and nothing is sent, since the credential goes to it:

```
node mcp-server/dist/cli.js models-setup '{"signIn":"gateway","credentialFile":"/home/me/secrets/gateway-key","address":"https://models.gateway.example","credentialKind":"bearer"}'
```

4. If the address is the right one, run the line it prints, which is the same command with `confirm` set to the address. The test then goes to that address. From then on, an address that changes without being confirmed again stops every session.
5. If the gateway has its own names for the models, give them with `names`, for example `"names":{"light":"small","standard":"medium","frontier":"large"}`. The setup checks that the gateway lists each name you set.
6. A team can keep the shared part (the address, the credential kind, the names and `budgetPath`) in the `modules.yaml` at the top of a workspace, under `models:`, and name the workspace with `workspace`. The machine's part, the sign-in and the path of the credential file, stays on the machine, in `config.json` of the install. The key's budget is asked of the gateway at `/key/info`, the LiteLLM proxy's path; a gateway with another path sets `budgetPath`.

### A gateway's entry beside another sign-in

`address`, `confirmedAddress`, `credentialKind` and `budgetPath` count with `signIn` `gateway` alone. If the machine's part names one of them with `key` or `subscription`, no session starts: sessions would go to the vendor while the setting reads as if they went to a gateway. Take the entry out, or set `signIn` to `gateway`. A `models-setup` command that names one of them sends nothing. It writes the machine's part anew from the command, so running it without the entry also takes a leftover one out of the file. If you meant a gateway, renew its key, since with `key` the credential in your file went to the vendor. A shared part may hold `address`, `credentialKind` and `budgetPath`, since a team shares it: nothing is refused, and where it holds an address, `models-status` says on its address line that it does not count for your sign-in.

### A session's name at the gateway

A program of your own that runs the console can give each session a name ([`host-for-a-program.md`](host-for-a-program.md#names)). A gateway can be told that name on every request, so that it counts and limits spending by name. Say which header it goes in with `nameHeader`. For LiteLLM, run this and then the line it prints, which confirms the address as above:

```
node mcp-server/dist/cli.js models-setup '{"signIn":"gateway","credentialFile":"/home/me/secrets/gateway-key","address":"https://models.gateway.example","credentialKind":"bearer","nameHeader":"x-litellm-customer-id"}'
```

- The key keeper takes out what the session itself sent in that header, in any capitals and with a low line or a hyphen alike, and puts the session's name there. A session without a name has it taken out and nothing put in.
- With `nameHeader` set, these headers of LiteLLM are taken out too: `x-litellm-customer-id`, `x-litellm-end-user-id`, `x-litellm-customer-org-alias`, `x-litellm-customer-member-id`, `x-litellm-tags` and `x-litellm-spend-logs-metadata`. LiteLLM's public pages describe them (read 2026-12-26). `x-litellm-customer-team-id` is taken out as well, though none of the pages read describes it.
- A gateway may be set to read further headers, for tags or for the customer. List them in `takenOut`, for example `"takenOut":["x-cost-centre"]`.
- For a session with a name, the address of a request keeps only the queries the command line sends itself.
- The body of a request is passed on unread. A gateway that puts a field of the body before the header is not served by this. LiteLLM does so for tags: `tags` or `metadata.tags` in the body count before the tags header, so a session can still choose the tags of its cost.
- A header that a request needs cannot be named in either entry: one that carries the credential, the connection, the length, kind or encoding of the body, or the version or betas of the service.
- Both entries are for a gateway and stay on the machine, in `config.json`. Beside `key` or `subscription` what the file holds of them is left out, and a `models-setup` command that names one of them there sends nothing. A workspace's `modules.yaml` may not hold them, since a session writes the workspaces. A later `models-setup` keeps them when you do not give them. To stop sending the name, remove `nameHeader` from `config.json`.
- Where `hostProgram` is set and no header is in effect, `models-status` says so on its `names` line.

## At the vendor, for a key

The limit Duncan keeps is a seat belt. The wall is the vendor's own, and it holds whatever Duncan or an agent does. For the key Duncan will use:

- Make a workspace of its own for it, so nothing else shares its money.
- Give that workspace a monthly spending limit, at an amount you can afford to lose.
- Add no payment method and buy no credit beyond what you mean to spend. Where the account is paid for by prepaid credit, keep only that credit in it.
- Turn auto-reload off, so a spent balance is not refilled.

Do the same at a gateway: a key with its own budget, set by whoever runs it.

## The spending limit

On a key and on a gateway, three amounts in dollars say how much may be spent: per month, per day and per session. A fourth, `warnShare`, is the share of the day or the month at which Duncan warns, three quarters when you give none. The session's amount may not be more than the day's, nor the day's more than the month's.

The amounts live in `spending-limit.yaml` at the root of the install. Nothing ships in it. You set them with `models-limit`, in a terminal, by typing:

```
node mcp-server/dist/cli.js models-limit '{"month":50,"day":5,"session":1}'
```

(The amounts here are an example. Choose your own.) The first time, month, day and session are all needed; later you may give only the one you raise, for example `'{"day":10}'`. The command shows the old and the new amounts side by side and writes only after you type `yes`.

It refuses, and changes nothing, when there is no terminal or when it finds that an agent is running it, and it answers with the line for you to type. That is how an assistant asks for a change: it gives you the line. The shipped settings, and the settings of every session Duncan starts, also deny agents the command, edits to `spending-limit.yaml` and edits under `assistant/models/`, where the count is kept.

### What happens before a session

Before each session Duncan reads the count and sets aside the most the session may cost, the session's amount, or less when the day or the month has less left or the job asks for less. The CLI is given that as its own cap. If what is left is under five cents, the session is refused, and the refusal says the amount that is reached, what has been spent, and when it opens again (midnight, or the first of the month, by the machine's clock) or the line that raises it. A key with no amounts set is refused with the line that sets them. A gateway with no amounts is let through with the job's own cap, and still counted.

When a session ends, its cost is counted: the figure the CLI reports. Some cases count as more, never less:

- A session that ends with no figure, a refused credential's among them, counts as its whole cap.
- A figure that is not a number counts as the cap.
- A session can pass its cap by one answer, since the CLI checks between answers. That is counted as reported.
- A conversation that is continued is counted for what it added.

Sessions running now hold their cap until they end, so two sessions are never given the same money. `models-status` shows what is spent and left today and this month, what running sessions hold, and the warning. On a gateway, `models-status '{"check":true}'` also asks the gateway for the key's budget; without `check` it sends nothing.

### Two things that can stop every session

- The count is a file of lines per month under `assistant/models/spending/`, in the machine's local time. A line that is cut off, for example by a power cut in the middle of a write, makes every session refuse, and the refusal names the file and the line to mend.
- A lock file stops two sessions from setting money aside at once. If a process dies in the few milliseconds it holds the lock, the next session waits five seconds and is refused, and the sentence names the file to remove. Remove it by hand.

## What the limit does not cover

- Sessions you open yourself, in a terminal, in VS Code or in the vendor's apps. They keep their own sign-in and Duncan does not see them.
- A determined agent running as the same user as you. It could edit the files that hold the limit and the count, since they belong to that user. The deny rules stop a mistake, and not a person set on it. The limit at the vendor, and the budget at the gateway, are the wall.
- What a session actually costs, where the CLI cannot know. The amounts are the CLI's own reckoning from its token counts and its price list. On a gateway that uses its own names for models, the CLI does not know the price of a name, so the figure is a guess. There the gateway's budget is the figure to trust.

## The key keeper

On a key and on a gateway, Duncan does not give a session the credential. It starts a small part of itself that listens for that one session, and the session gets an address and a pass. In the sandbox ([`sandbox.md`](sandbox.md)) the keeper listens on a socket in a folder only your user can enter, and the session reaches it at `http://127.0.0.1:4100` on the sandbox's own loopback: nothing listens on a port of the machine for it. The keeper passes the session's requests on to the one address the install is set to, with the real credential in the pass's place. It passes on only what a session needs (a message, a count of its tokens, the list of models), changes nothing of a question's or an answer's body, and follows no redirect. It can put a session's name on a request to a gateway ([above](#a-sessions-name-at-the-gateway)). The pass is worth nothing once the session has ended. When the service refuses the credential, the session is ended at once. The settings of the session also deny reading the credential file, and Duncan's own hooks still run.

What it cannot do alone: stop a command that is bent on the file. For the sessions Duncan starts, the sandbox does: the credential file is never visible inside, so a command bent on it finds nothing, whether it names the file, puts the name together or walks the folder. For a session you open yourself, a session's commands run as your user and the file is yours, so a command allowed to run anything could read it. Outside the sandbox the deny rules and the keeper keep the credential out of a session's environment and out of an honest session's reach, which is the case that matters when an assistant makes a mistake. They are not a lock against an agent that means to get it. An agent that is allowed to edit the settings file could also change where the credential goes: an address that is no longer the confirmed one stops every session, but an agent allowed to edit both could change both. This is why the settings of the sessions Duncan starts deny edits to `config.json`, and why Duncan's user, on a machine of its own, should have no right to act as root. A user that can run anything as root can reach every file there is.

## A hold

A hold is a stop put on every session of the install when one was found signed in with something other than the setting: a key where the subscription was expected, for example. The session is ended and the hold written to `assistant/models/hold.json`. `models-status` shows it on its hold line. Nothing starts until you have looked at what the hold says and run `models-setup` again, which lifts it.

## The night shift

Under each sign-in the night's budget is decided as `assistant/night-shift/README.md` says. The morning report names the sign-in and, on a key or a gateway, gives what the night counted and what is left.
