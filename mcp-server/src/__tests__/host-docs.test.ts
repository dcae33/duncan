import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SILENT_AFTER_SLEEP_MS } from "../host/run-clock";
import { CONNECTION_LOST, HOST_RUN_LIMIT_MS } from "../host/runs";
import { WRITTEN_BY_A_QUESTION } from "./helpers/question-writes";
import { LINK_OPENED_ALREADY, NOT_THE_PERSONS_BROWSER, PASS_HEADER, PASS_SCRIPT_PATH } from "../host/pass";

const repoRoot = join(__dirname, "..", "..", "..");
const read = (...segments: string[]): string => readFileSync(join(repoRoot, ...segments), "utf-8");

const section = (text: string, from: string, to: string): string => {
  const start = text.indexOf(from);
  expect(start).toBeGreaterThanOrEqual(0);
  const end = text.indexOf(to, start + from.length);
  expect(end).toBeGreaterThan(start);
  return text.slice(start, end);
};

describe("the agent rules on the console", () => {
  const rule = section(read("domains", "it", "agent-rules.md"), "## The Console Is the Person's", "\n## ");

  it("say to give the command for the person's own terminal and the address, and that one host runs per install", () => {
    expect(rule).toContain("give the person the command to run in their own terminal, `node mcp-server/dist/cli.js serve '{}'`, and the address, `http://127.0.0.1:7317` unless a port is given");
    expect(rule).toContain("tell them to open the link the host prints there");
    expect(rule).toContain("One host runs per install");
  });

  it("say that an agent does not start the host, and why, and what it says of a host already running", () => {
    expect(rule).toContain("An agent does not start the host itself: the link is for the person's eyes, and an agent's output is kept on disk, where another agent could read it.");
    expect(rule).toContain("An agent that finds a host already running gives its address and says that the person opens the link from the terminal they started it in.");
  });

  it("forbid opening the link, sending a write and looking for the pass, and say why, with no word of handing the link over", () => {
    expect(rule).toContain("never opens that link, never sends a write to the console and never looks for the pass");
    expect(rule).toContain("the pass is what tells the person's browser from an agent");
    expect(rule).not.toContain("hands the link over");
    expect(rule).not.toMatch(/started `serve` for the person/);
  });

  it("say the console's sessions are the person's writes, and where the page is", () => {
    expect(rule).toContain("never answers a step or a question of a session of the host");
    expect(rule).toContain("never starts or stops one through the console");
    expect(rule).toContain("those are the person's writes");
    expect(rule).toContain("`/sessions/{id}`");
    expect(rule).toContain("held by the rule on the sandbox above");
    expect(rule).not.toMatch(/looks? for a way round/);
  });

  it("are plain, with no em dash", () => {
    expect(rule).not.toContain("\u2014");
  });
});

describe("the reference of serve", () => {
  const reference = section(read("mcp-server", "TOOLS.md"), "## serve (web companion, tier 2)", "\n## ");
  const added = [section(reference, "- **One host per install**", "\n- **Card UI**"), read("mcp-server", "TOOLS.md").slice(read("mcp-server", "TOOLS.md").indexOf("## approve"), read("mcp-server", "TOOLS.md").indexOf("## sync_conventions"))];

  it("says one host runs per install and what a second start answers", () => {
    expect(reference).toContain("A second `serve` of the same install, on the same port or another, starts nothing and ends with exit 78");
    expect(reference).toContain("A host of this install is running at http://127.0.0.1:{port}, started {time} as process {pid}: its pages can be read there, its buttons need the link its own terminal printed, and it is to be stopped before another is started.");
  });

  it("says what serve does when the address is not there, the clock jumps or the connection to the model is lost", () => {
    for (const said of [
      "the name of one network interface",
      "waits for it",
      "nothing listens",
      "`closed`",
      `${SILENT_AFTER_SLEEP_MS / 60_000} minutes`,
      `${HOST_RUN_LIMIT_MS / 3_600_000} hours`,
      CONNECTION_LOST,
    ]) {
      expect(reference).toContain(said);
    }
  });

  it("says where the record is, what it holds, and that no session can write it", () => {
    expect(reference).toContain("`assistant/host/host.json`");
    expect(reference).toContain("nothing that lets a program act as the person");
    expect(reference).toContain("No session can write the folder: the sandbox holds `assistant/host/` read-only, and the generated settings deny `Edit` and `Write` there.");
  });

  it("says what the link does, that it is printed once, opens once and is never stored, and that a host started again needs the new link", () => {
    expect(reference).toContain("prints the link `http://127.0.0.1:{port}/open?secret={secret}` once");
    expect(reference).toContain("The link opens once.");
    expect(reference).toContain(`A second opening, with the same secret, is refused with 403 and sets nothing: "${LINK_OPENED_ALREADY}"`);
    expect(reference).toContain("never written to a file, an environment, a record or a log, and never printed again");
    expect(reference).toContain("A host started again makes new ones, so a browser that kept the old pass, from a bookmark for example, is refused until it opens the new link.");
  });

  it("says the two things a write needs, where the browser keeps each, how long the cookie is kept and why a cookie alone is refused", () => {
    expect(reference).toContain("`HttpOnly`, `SameSite=Strict`, no domain, `Max-Age` of 30 days");
    expect(reference).toContain("keeps it in the browser's `localStorage` for the console's own address with its port");
    expect(reference).toContain(`A write needs both values: the cookie, and the second value in the header \`${PASS_HEADER}\``);
    expect(reference).toContain("A cookie alone is refused, since a browser sends it to every server on 127.0.0.1 whatever its port, and the second value only the console's own pages can read.");
    expect(reference).toContain(`\`${PASS_SCRIPT_PATH}\``);
  });

  it("says which requests ask for the pass and what a refusal says", () => {
    expect(reference).toContain("`POST /api/{claim-task|update-status|complete|answer-card}`");
    expect(reference).toContain(`then one without the pass ("${NOT_THE_PERSONS_BROWSER}")`);
    expect(reference).toContain("The pages and the reads ask for no pass.");
  });

  it("names the pages of sessions with their addresses and what a missing session answers", () => {
    for (const phrase of ["`GET /sessions/{id}`", "`GET /desk/{id}`", "`/scripts/first-page.js`", "`/scripts/session.js`", "`GET /sessions/{id}/items?after={place}`", "404 `Session not found`"]) {
      expect(reference).toContain(phrase);
    }
  });

  it("gives each write of sessions with its form, and says there is no allowing always and that a server without a pass takes no write", () => {
    for (const name of ["session-start", "session-send", "session-take-back", "session-stop", "session-go-on", "session-answer-step", "session-answer-question"]) {
      expect(reference).toContain(`\`${name}\``);
    }
    for (const phrase of ["The request is not of the form this address takes", "The first answer counts", "There is no address that allows a step always", "a server started without a pass takes none", "whatever name an object has by itself", "There is no project {name} in this install: no session was started."]) {
      expect(reference).toContain(phrase);
    }
  });

  it("gives the reads, the stream and how a reader comes back to its place", () => {
    for (const phrase of ["`GET /host/sessions`", "`GET /host/sessions/{id}/events?after={place}`", "`GET /host/sessions/{id}/stream`", "`Last-Event-ID`", "`event: state`", "nothing before and nothing twice", "ask for no pass and change nothing"]) {
      expect(reference).toContain(phrase);
    }
  });

  it("says what the records under assistant/host hold and which side writes which", () => {
    for (const phrase of ["`sessions/{id}/`", "`session.json`", "`events.jsonl`", "`sent.jsonl`", "`conversation/`", "`asked/`", "`answers/`", "written by the approval tool from inside the sandbox", "written by the host alone"]) {
      expect(reference).toContain(phrase);
    }
  });

  it("gives the setting with its default and what a wrong value does, in the place the settings are listed", () => {
    const tools = read("mcp-server", "TOOLS.md");
    const settings = tools.slice(tools.indexOf("**Settings.**"), tools.indexOf("\n\n", tools.indexOf("**Settings.**")));
    expect(settings).toContain("`hostSessionsAtOnce`");
    expect(settings).toContain("3 when it is absent or null");
    expect(settings).toContain("`serve` refuses to start");
  });

  it("gives the two settings of the class with their default and what a wrong value does, in the place the settings are listed", () => {
    const tools = read("mcp-server", "TOOLS.md");
    const settings = tools.slice(tools.indexOf("**Settings.**"), tools.indexOf("\n\n", tools.indexOf("**Settings.**")));
    for (const phrase of ["`hostSessionClass`", "`hostProjectClasses`", "standard when it is absent or null", "a project the install does not hold is left alone", 'hostSessionClass in config.json is "huge": it must be one of light, standard, frontier']) {
      expect(settings).toContain(phrase);
    }
  });

  it("gives the start address with its class, the order that decides it, its refusal and the class set aside, and the sign in the part a page asks for", () => {
    for (const phrase of ['"modelClass"', "may be left out", '"huge" is not a class of model: the classes are light, standard, frontier. No session was started.', "is set aside", "the class fixed for the project, the class sent, the project's default, the install's default, standard", "`modelClass`", '"work-sign"']) {
      expect(reference).toContain(phrase);
    }
  });

  it("names the entry that fixes a class only as what the code that starts the host can give, and no member, administrator or paid part", () => {
    expect(reference).toContain("`fixedClassOf`");
    expect(reference).toContain("The code that starts the host can give");
    expect(reference).toContain("`serve` gives none");
    expect(reference).not.toMatch(/\bmembers?\b|administrator|\bpaid\b/i);
  });

  it("lists the approval tool among the server's tools, as offered only to a session of the host", () => {
    const tools = read("mcp-server", "TOOLS.md");
    const part = section(tools, "# Part 2", "## Choosing the right surface");
    expect(part).toContain("## approve");
    expect(part).toContain("Offered only to a session of the host");
    expect(part).toContain("`DUNCAN_HOST_ASKED`");
  });

  it("says which folders another account can read are told, what is not seen and that nothing is closed", () => {
    for (const phrase of ["**Folders another account can read**", "`chmod go-rwx`", "`chmod go-w`", "access lists beside them are not seen", "It closes nothing", "every account of the machine can read its pages", "`CLAUDE_CODE_OAUTH_TOKEN`", "**Whose host it is**"]) {
      expect(reference).toContain(phrase);
    }
    expect(read("mcp-server", "src", "cli.ts")).toContain("Every account of this machine can read these pages at this address");
  });

  it("is plain, with no em dash in what this release added", () => {
    for (const text of added) expect(text).not.toContain("\u2014");
  });
});

describe("asking a question, in the documents", () => {
  const asking = (): string => section(read("docs", "guides", "host-sessions.md"), "## Ask a question", "\n## ");

  it("says when to ask, what a question reads and where that goes, what it has not, and what holds it", () => {
    for (const phrase of [
      "Ask when you want to know something. Start a session when something is to be done.",
      "It reads all of the install's folders",
      "and no other file of the machine",
      "the command line's own sign-in file is denied to it by name",
      "What it reads goes to the vendor of the model, as in a session.",
      "It has no web, no shell and no way to change a file",
      "nothing is put to you to allow",
      "For your workspaces, your `codebases` folder and the scratch folder either alone would hold",
      "are held by the tools alone",
      "shows it your folders read-only",
      "(`Read`, `Glob`, `Grep`), with nobody to ask",
      "a question never becomes a session",
      "It takes a place in the line",
    ]) {
      expect(asking()).toContain(phrase);
    }
  });

  it("says of the list's last file when it is written and what follows", () => {
    expect(asking()).toContain("`assistant/models/hold.json`: only where a run shows another sign-in than the setting's, after which no session starts until the models are set up again.");
  });

  it("names what is written all the same, the list the test of the real command line holds and no other", () => {
    const list = asking().slice(asking().indexOf("Something is written all the same"), asking().indexOf("Outside the install"));
    expect([...list.matchAll(/`(assistant\/[^`]+)`/g)].map((found) => found[1]).sort()).toEqual([...WRITTEN_BY_A_QUESTION].sort());
  });

  it("gives the address, the kind in the record and what an earlier engine does with it", () => {
    const reference = read("mcp-server", "TOOLS.md");
    for (const phrase of ["`session-ask` takes `{\"words\": \"{text}\"}` and nothing else", "`\"kind\": \"question\"` and `\"format\": 2`", "An engine of an earlier release reads only format 1", "never goes on with it as a session that writes"]) expect(reference).toContain(phrase);
  });

  it("is named in the guide on the home network", () => {
    expect(read("docs", "guides", "home-network.md")).toContain("[Ask a question](host-sessions.md#ask-a-question)");
  });
});

describe("the guide on the host's sessions", () => {
  const guide = read("docs", "guides", "host-sessions.md");

  it("says how to open the console, that the link is printed once and why a bookmark is refused after a restart", () => {
    for (const phrase of ["serve '{}'", "Open this link in your browser to let that browser change things here. It opens once, and it is printed only now:", "printed once and is kept nowhere", "A console that is started again makes a new link", "bookmarked", "One console runs per install", NOT_THE_PERSONS_BROWSER]) {
      expect(guide).toContain(phrase);
    }
  });

  it("says the link opens once, what the browser then holds, and what to do when a browser has lost its pass", () => {
    for (const phrase of [
      "It opens once.",
      `A link opened a second time opens nothing and says so: "${LINK_OPENED_ALREADY}"`,
      "a cookie, which the browser keeps for 30 days, and a second value, which it keeps for the console's own address with its port",
      "asks for both",
      "the link is left neither in the address bar nor in the history",
      "A browser with scripts off is told so on the link's page",
      "If you lose the link, or the browser has lost its cookie or its second value, or you want to use another browser, stop the console with Ctrl-C and start it again.",
      'those sessions show as "Interrupted", and go on at a click',
    ]) {
      expect(guide).toContain(phrase);
    }
    expect(guide).not.toContain("The link works as often as you open it");
    expect(guide).not.toContain("The cookie has no expiry date");
  });

  it("says the person starts the console in their own terminal, an agent only giving the command", () => {
    expect(guide).toContain("Start it yourself, from the install, in a terminal of your own that you leave open. An agent asked to open the console gives you this command and the address, and does not start it");
  });

  it("says what another server at 127.0.0.1 can do with the cookie now, and what the pass cannot guard against", () => {
    const against = section(guide, "## What it protects against", "\n## What it does not");
    expect(against).toContain("**A server that is sent your cookie.**");
    expect(against).toContain("**A link read later.**");
    const not = section(guide, "## What it does not protect against", "\n## ");
    expect(not).toContain("**A program you run yourself on the machine.**");
    expect(not).toContain("is still sent the cookie, since a browser sends a cookie by host name and not by port. It can do nothing with it: a write also needs the second value");
    expect(not).toContain("**A link opened before you.**");
    expect(not).not.toContain("could use it for as long as this console runs");
  });

  it("says how a second start ends, and what a sleep and a lost connection leave", () => {
    expect(guide).toContain("with exit code 78");
    for (const phrase of ["After a sleep", "connection to the model", "Go on", "home-network.md#"]) expect(guide).toContain(phrase);
  });

  it("says how a session starts, what it is, and that no sandbox means no session", () => {
    for (const phrase of ["Start a session", "No project", "opened at the root of the install", "A machine that cannot build the sandbox starts no session: the install is a trial", "Not started"]) {
      expect(guide).toContain(phrase);
    }
  });

  it("says that the first page follows its list, shows a last line as words and says when the browser holds no pass, and that the host's message is shown as the host's", () => {
    for (const phrase of ["The first page follows its list by itself", "while you have written something in the form", "while the tab is hidden", "shown as its words", "holds no second value of the pass", "under \"Sent by the host\""]) {
      expect(guide).toContain(phrase);
    }
    expect(guide).not.toContain("Following the list live");
  });

  it("says that on a trial a card stands in place of the form, and offers no way to run sessions open", () => {
    expect(guide).toContain("On a trial the form is not there: one card in its place says that the install is a trial and cannot start sessions, why, and what makes it full.");
    expect(guide).toContain("on a trial, the trial's sentence");
    expect(guide).not.toMatch(/run open|runs open|sessions to run open|sandbox setting/);
  });

  it("says what a session may write and the empty folders seen while a run goes", () => {
    for (const phrase of ["## What a session may write", "`.ai/scratch`", "the engine", "git hooks", "empty folders"]) {
      expect(guide).toContain(phrase);
    }
  });

  it("says how a step and a question are answered, with no allowing always", () => {
    for (const phrase of ["There is no button that allows always", "The first answer counts", "allow outright is not asked", "never offered", "only reads", "Refuse to answer", "over 64 KiB"]) {
      expect(guide).toContain(phrase);
    }
  });

  it("says what messages, the stop, the line, an interrupted session, the cost and the desk sessions do", () => {
    for (const phrase of ["the words you wrote go with it", "A question is told instead that nothing was changed", "Take back", "Stop", "At most three sessions run at once", "`hostSessionsAtOnce`", "Interrupted", "Go on", "counted", "Opened elsewhere", "last seven days", "can be read"]) {
      expect(guide).toContain(phrase);
    }
  });

  it("says what the guard protects against and what it does not", () => {
    const protects = section(guide, "## What it protects against", "\n## ");
    const doesNot = section(guide, "## What it does not protect against", "\n## ");
    for (const phrase of ["A session answering for you", "A page of another site", "A request under another name"]) expect(protects).toContain(phrase);
    for (const phrase of ["by host name and not by port", "A session's own requests", "The reads", "A repository the session makes itself"]) {
      expect(doesNot).toContain(phrase);
    }
  });

  it("says how it lives beside the vendor's own apps", () => {
    const beside = section(guide, "## Beside the vendor's own apps", "\n## ");
    expect(beside).toContain("nothing of the vendor's cloud");
    expect(beside).toContain("not listed in the vendor's apps");
  });

  it("says what the sign shows, what its time means, and that the page ends nothing and warns at no length of silence", () => {
    const sign = section(guide, "## While a run goes", "\n## ");
    for (const phrase of ["Starting the agent", "Thinking", "Running a step", "A call to the service failed. Trying again", "Waits for your answer", "last sign of life 43 s ago", "61 min 5 s", "ends no run and gives no warning", "Sending your message", "This page no longer hears from the host", "reduced motion", "was tried again 3 times"]) {
      expect(sign).toContain(phrase);
    }
  });

  it("says the choice of the class in the form, the two settings with their default and what a wrong value does, and names no fixed class", () => {
    const model = section(guide, "## The model a session runs on", "\n## ");
    for (const phrase of ['"Model"', "light, standard and frontier", "Standard (sonnet)", "`hostSessionClass`", "`hostProjectClasses`", "standard when it is not set", "stops the console from starting", "Class: standard. Model reported:", "No class was chosen."]) {
      expect(model).toContain(phrase);
    }
    expect(guide).not.toContain("It names no model, so the command line chooses its own default.");
    expect(guide).not.toMatch(/\bmembers?\b|administrator|\bpaid\b|fixedClassOf/i);
  });

  it("says of two people where the steps are, what stands in place of the form and what another account sees", () => {
    for (const phrase of ["home-network.md#two-people-on-one-machine", "`hostPerson`", '"No session can start yet"', "sessions on hold", "A sign-in that has run out is not seen", "**Another account of the machine.**", "What you write to a session is not on one."]) {
      expect(guide).toContain(phrase);
    }
    expect(read("mcp-server", "src", "dashboard", "sessions-view.ts")).toContain("<h2>No session can start yet</h2>");
  });

  it("is plain, with no em dash, and holds no identifier of a task or a requirement", () => {
    expect(guide).not.toContain("—");
    expect(guide).not.toMatch(/\bP\d\.\d\b|\bFR-\d|\bSC-\d/);
  });

  it("is in the docs index and in the guide on the sandbox", () => {
    expect(read("docs", "README.md")).toContain("host-sessions.md");
    const sandbox = read("docs", "guides", "sandbox.md");
    expect(sandbox).toContain("a session of the console's host");
    expect(sandbox).toContain("host-sessions.md");
  });
});
