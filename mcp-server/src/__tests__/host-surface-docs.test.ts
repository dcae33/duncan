import { spawn, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, engineDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { endHost, startHost, type HostStart } from "../host/instance";
import { readProgramPass } from "../host/program";
import { COST_KINDS, createSession, ENDED_HOW, listSessions, SESSION_STATES } from "../host/sessions";
import { reachSchema, SURFACE_PARTS } from "../host/surface";
import { listRepoFiles } from "../product/classify";
import { classifyPath, parseManifest } from "../product/manifest";
import { MAX_REACH_FOLDERS } from "../sandbox/rules";
import { resolveHostProgram } from "../workspaces/part-settings";
import { makeFakeClaude } from "./helpers/fake-claude";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";
import { ADDRESSES } from "./helpers/stand-in-program";

/** The guide for a program: it names what a program uses, its example runs, and nothing published says more than the engine does. */

jest.setTimeout(40_000);

const repoRoot = join(__dirname, "..", "..", "..");
const read = (...path: string[]): string => readFileSync(join(repoRoot, ...path), "utf-8");
const GUIDE = "docs/guides/host-for-a-program.md";
const guide = read(GUIDE);
const block = (language: string, after = ""): string => {
  const found = new RegExp(`\`\`\`${language}\\n([\\s\\S]*?)\\n\`\`\``).exec(guide.slice(guide.indexOf(after)));
  if (found === null) throw new Error(`the guide has no ${language} block`);
  return found[1];
};

let folder: string;
let host: HostStart | undefined;

function within<T>(waited: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_resolve, reject) => (timer = setTimeout(() => reject(new Error(`waited too long for ${what}`)), 15_000)));
  return Promise.race([waited, late]).finally(() => clearTimeout(timer));
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "host-surface-docs-"));
  TEST_ROOT = join(folder, "install");
  mkdirSync(TEST_ROOT, { recursive: true });
});
afterEach(async () => {
  if (host?.started === true) await within(endHost(TEST_ROOT, host), "the host's end");
  host = undefined;
  await rm(folder, { recursive: true, force: true });
});

describe("the guide for a program", () => {
  it("names every address the stand-in program uses, and no other", () => {
    const named = new Set([...guide.matchAll(/`(GET|POST) (\/(?:host|api)\/[a-z{}/-]+)`/g)].map((found) => `${found[1]} ${found[2]}`));
    expect([...named].sort()).toEqual([...ADDRESSES].sort());
  });

  it("makes a pass the host takes, in a file of its owner alone, with no pass in the commands", () => {
    const home = join(folder, "home");
    mkdirSync(home);
    execFileSync("bash", ["-c", block("sh")], { env: { HOME: home, PATH: process.env.PATH }, timeout: 10_000 });
    const passFile = join(home, ".config", "duncan", "program.pass");
    expect(statSync(passFile).mode & 0o777).toBe(0o600);
    const pass = readProgramPass({ passFile }, [TEST_ROOT]);
    expect(block("sh")).not.toContain(pass);
  });

  it("has an example that runs as it stands: it starts a session, follows it and stops it", async () => {
    const passFile = join(folder, "pass");
    writeFileSync(passFile, "Kq7#vZ2m!Rt9xLp4Wd8sHf3nGb6cJy1aUe5o\n");
    chmodSync(passFile, 0o600);
    const hold = join(folder, "hold");
    mkdirSync(hold);
    host = await within(startHost(TEST_ROOT, 0, { program: { passFile }, runs: { program: [makeFakeClaude(folder).program], environment: { FAKE_HOLD: hold }, install: { workspaces: [], checkSpending: () => undefined, ...OUTSIDE_SANDBOX } } }), "the host's start");
    if (!host.started) throw new Error(host.sentence);
    const script = join(folder, "my-script.mjs");
    writeFileSync(script, block("js"));
    const child = spawn(process.execPath, [script, "Hello."], { cwd: folder, env: { HOME: folder, DUNCAN_ADDRESS: host.record.address as string, DUNCAN_PASS_FILE: passFile, DUNCAN_LOOKS: "2" } });
    let said = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => (said += chunk.toString()));
    try {
      const code = await within(new Promise((resolve) => child.on("close", resolve)), "the script");
      expect({ code, said }).toEqual({ code: 0, said: expect.stringContaining("The run was stopped on the person's word.") as string });
    } finally {
      child.kill("SIGKILL");
    }
    expect(said).toMatch(/^Started [0-9a-f]{32}\n/);
    expect(listSessions(TEST_ROOT).sessions).toMatchObject([{ name: "my-script", state: "done", lastEnd: { how: "stopped" } }]);
    // The stand-in wrote that it held, so the stop ended a run that was going.
    expect(readdirSync(hold).some((file) => file.endsWith(".held"))).toBe(true);
    expect(existsSync(script)).toBe(true);
  });

  it("has in its table of refusals what a host answers", async () => {
    const passFile = join(folder, "pass");
    writeFileSync(passFile, "Kq7#vZ2m!Rt9xLp4Wd8sHf3nGb6cJy1aUe5o\n");
    chmodSync(passFile, 0o600);
    host = await within(startHost(TEST_ROOT, 0, { program: { passFile }, runs: { program: [makeFakeClaude(folder).program], install: { workspaces: [], checkSpending: () => undefined, ...OUTSIDE_SANDBOX } } }), "the host's start");
    if (!host.started) throw new Error(host.sentence);
    const { port } = host.handle;
    const withPass = "Host: 127.0.0.1\r\nAuthorization: Bearer Kq7#vZ2m!Rt9xLp4Wd8sHf3nGb6cJy1aUe5o\r\nConnection: close\r\n";
    /** The status and the body of what comes back, off the socket. */
    const answer = (bytes: string): Promise<[number, string]> =>
      within(
        new Promise((resolve) => {
          const socket = connect({ host: "127.0.0.1", port }, () => socket.write(bytes));
          let received = "";
          socket.on("data", (chunk: Buffer) => (received += chunk.toString()));
          socket.on("error", () => {});
          socket.on("close", () => resolve([Number(received.split(" ")[1] ?? 0), received.slice(received.indexOf("\r\n\r\n") + 4)]));
        }),
        "an answer",
      );
    const asked = (line: string, body = ""): Promise<[number, string]> => answer(`${line} HTTP/1.0\r\n${withPass}Content-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`);
    const inData = (text: string): string => JSON.stringify({ error: text });

    expect(await asked("GET /nowhere")).toEqual([404, "Not found"]);
    expect(await asked("POST /api/nowhere", "{}")).toEqual([404, inData("Unknown command: nowhere")]);
    expect(await asked("GET /api/session-send")).toEqual([405, inData("Use POST for write endpoints")]);
    expect(await asked("POST /host/sessions", "{}")).toEqual([405, "Method Not Allowed"]);
    expect(await asked("GET //[")).toEqual([400, "Bad request"]);
    const fails = (): never => {
      throw new Error("a fault");
    };
    Object.assign(host.runs, { send: fails, asItStands: fails });
    expect(await asked("POST /api/session-send", '{"session":"s","text":"t"}')).toEqual([500, inData("a fault")]);
    createSession(TEST_ROOT, { project: null, firstWords: "the words" });
    expect(await asked("GET /host/sessions")).toEqual([500, "Render error: a fault"]);
    expect(await answer("NOT A REQUEST\r\n\r\n")).toEqual([400, ""]);
    expect(await answer(`GET / HTTP/1.1\r\nx: ${"a".repeat(20_000)}\r\n\r\n`)).toEqual([431, ""]);
    // The same fault after the pass was shown.
    const after = await within(
      new Promise<string>((resolve) => {
        const socket = connect({ host: "127.0.0.1", port }, () => socket.write(`GET /host/surface HTTP/1.1\r\n${withPass.replace("Connection: close\r\n", "")}\r\n`));
        let received = "";
        socket.on("data", (chunk: Buffer) => {
          if (received === "") socket.write("NOT A REQUEST\r\n\r\n");
          received += chunk.toString();
        });
        socket.on("error", () => {});
        socket.on("close", () => resolve(received));
      }),
      "the end of a connection",
    );
    expect(after.match(/HTTP\/1\.1 \d+/g)).toEqual(["HTTP/1.1 200"]);
    // Too slow is ended without an answer: the time of a new connection ends before the time of a head.
    expect(await answer("GET / HTTP/1.1\r\n")).toEqual([0, ""]);

    for (const row of ["| `404` | `Not found`", "| `405` |", "| `500` |", "| `400`, `431` | none |", "without an answer"]) expect(guide).toContain(row);
  });

  it("says that a name parts the addresses and not the sessions themselves, in both places", () => {
    expect(guide.split("can read the records of another's")).toHaveLength(3);
  });

  it("says the number's promise, what it does not hold against, what becomes of named sessions and that tries never lock", () => {
    for (const phrase of [
      "taken away, renamed, given another meaning or newly required",
      "The account the host runs under",
      "The administrator of the machine",
      "## If you take the setting out",
      "are no part of this surface",
      "They never lock the pass",
      "`%2B`",
      "holds `name` twice counts the last one",
    ]) {
      expect(guide).toContain(phrase);
    }
    expect(guide).not.toContain("\u2014");
  });

  it("says each word of a reach's form, as the host takes it", () => {
    const section = guide.slice(guide.indexOf("## A reach"), guide.indexOf("## The addresses"));
    expect(Object.keys(reachSchema.shape)).toEqual(["read", "write"]);
    for (const phrase of [
      '`"reach"` is `{"read"?, "write"?}`',
      "by their full paths",
      "Either list may be empty or left out",
      '`"reach": {}` has its own folder alone',
      "every shell command, one that only lists or searches among them",
      `At most ${MAX_REACH_FOLDERS} folders`,
      "never changed. A question takes none, and neither does a message",
      "To read:",
      "To write:",
      "`reach.own`",
      "judged by its real path",
    ]) {
      expect(section).toContain(phrase);
    }
    expect(guide).toContain(`"parts": [${SURFACE_PARTS.map((part) => `"${part}"`).join(", ")}]`);
    expect(guide).toContain('"name"?, "reach"?}`');
    expect(() => reachSchema.parse((JSON.parse(block("json", "## A reach")) as { reach: unknown }).reach)).not.toThrow();
  });

  it("says every limit of a reach", () => {
    const section = guide.slice(guide.indexOf("## A reach"), guide.indexOf("## The addresses"));
    for (const phrase of [
      "A link in the own folder is followed by whoever reads there from outside",
      "should refuse links",
      "the file the command line keeps your login in lies in the session's view",
      "every other shell command waits for your answer",
      "A command you allow can print it",
      "What the session read goes to the service of the model",
      "Whoever can write into a folder of the reach can give the session words to read",
      "cannot be renamed or removed by the session",
      "A very large install",
      "at most 1,500 mounts",
      "the run does not start",
      "your message waits",
      "The console never clears it away",
    ]) {
      expect(section).toContain(phrase);
    }
  });

  it("says what to do at each state, and every way a run and its cost are told", () => {
    const table = guide.slice(guide.indexOf("## A session from start to end"), guide.indexOf("**To follow a session**"));
    for (const state of SESSION_STATES) expect(table).toContain(`| \`${state}\` |`);
    for (const word of [...ENDED_HOW, ...COST_KINDS]) expect(guide).toContain(`\`${word}\``);
  });

  it("has settings of the line that the host takes", () => {
    const { hostProgram } = JSON.parse(block("json", "## The line")) as { hostProgram: unknown };
    expect(resolveHostProgram(hostProgram, undefined)).toEqual({ setting: hostProgram });
  });

  it("says where a cap, a count, a line and a name do not hold, and what each part is", () => {
    for (const phrase of [
      "The cap is held between two answers of the model",
      "The sum of the entries can be higher than what was spent",
      "It can also be lower, where no later run reports",
      "may work without holding a place",
      "A step refused without being shown to you counts",
      "only waits for a background agent counts",
      "what a gateway takes from the body is not held to the name",
      "their records have a newer `format`",
      "under the question's own text",
      "or if a part you use is missing",
    ]) {
      expect(guide).toContain(phrase);
    }
    const promise = guide.slice(guide.indexOf("## What the number promises"), guide.indexOf("## If you take the setting out"));
    for (const part of SURFACE_PARTS) expect(promise).toContain(`\`${part}\``);
  });

  it("names no organisation, no signing in of people, no role and no host for several people", () => {
    expect(guide).not.toMatch(/organi[sz]ation|single[\s-]+sign[\s-]+on|\bsign(s|ed|ing)?[\s-]+in\b|\bSSO\b|\broles?\b|several\s+people|multi-?user/i);
  });

  it.each(["docs/guides/host-sessions.md", "docs/README.md", "mcp-server/TOOLS.md"])("is pointed to by %s", (path) => {
    expect(read(path)).toContain("host-for-a-program.md");
  });
});

const NOT_THE_ENGINE = /shared[\s-]+host|paid[\s-]+part/i;
const TEXT = /\.(md|mdc|txt|html|ya?ml|toml)$|(^|\/)(\.cursorrules|LICENSE|NOTICE)$/;
const holding = (texts: [string, string][]): string[] => texts.filter(([, text]) => NOT_THE_ENGINE.test(text)).map(([path]) => path);

describe("every text the engine publishes", () => {
  it("speaks of no shared host and no paid part, and a planted one is found", async () => {
    const manifest = parseManifest(read("engine-manifest.yaml"));
    const published = (await listRepoFiles(repoRoot)).files.filter((path) => ["engine", "neutralized"].includes(classifyPath(manifest, path).class) && TEXT.test(path));
    expect(published).toEqual(expect.arrayContaining(["CHANGELOG.md", "README.md", "mcp-server/TOOLS.md", GUIDE]));
    const texts = published.map((path): [string, string] => [path, read(path)]);
    expect(holding(texts)).toEqual([]);
    expect(holding([...texts, ["planted.md", "There is a shared\nhost for this."], ["second.md", "That is a paid part."]])).toEqual(["planted.md", "second.md"]);
  });
});
