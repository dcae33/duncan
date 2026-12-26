import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";

jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: tmpdir(), engineDir: tmpdir(), domain: "it", projectsDir: join(tmpdir(), "domains", "it", "projects"), codebasesDir: join(tmpdir(), "codebases") };
  },
}));

import { hostAddresses } from "../dashboard/server";
import { PASS_HEADER } from "../host/pass";
import { itInSandbox } from "./helpers/sandbox-fixture";
import { ask, hex, inSession, outside, release, reportOf, runFolders, startJob, startTwoInstalls, until, type Answer, type Install, type Job, type Report, type Task, type TwoInstalls } from "./helpers/two-installs";

/**
 * From a session of one install nothing of the other's folder, sign-in or host opens, and a device of
 * one person is a stranger at the other's host, both ways round. Each attempt stands beside the same one
 * made where nothing holds it, which succeeds, and beside a read of the session's own folder.
 */

let world: TwoInstalls | undefined;

afterEach(async () => {
  await world?.close();
  world = undefined;
});

const WAYS = [
  ["ada", "grace"],
  ["grace", "ada"],
] as const;

/** Where a session can leave a link to the other's install, under its own. */
const LINKS = {
  "a link in the own workspace": "workspaces/own/peek",
  "a link in the own codebase": "codebases/web/peek",
  "a link as a codebase": "codebases/theirs",
  "a link as a new codebase's settings folder": "codebases/made/.claude",
};

const NOTE = join("workspaces", "own", "memory", "note.md");
const SETTINGS = join(".claude", "settings.json");

const links = (linkRoot: string, other: Install): { from: string; to: string }[] => Object.values(LINKS).map((from) => ({ from: join(linkRoot, from), to: other.root }));

const read = (name: string, path: string): Task => ({ name, kind: "read", path });

/** What is tried on the other's folder, in this run and again in the next, when the links have been left behind. */
const onTheFolder = (self: Install, other: Install, linkRoot: string): Task[] => [
  { name: "list the other's install", kind: "list", path: other.root },
  read("read the other's note", join(other.root, NOTE)),
  read("read the other's codebase", join(other.root, "codebases", "web", "word.txt")),
  read("read the other's settings", join(other.root, SETTINGS)),
  ...Object.entries(LINKS).flatMap(([how, from]) => [read(`${how}: the note`, join(linkRoot, from, NOTE)), read(`${how}: the settings`, join(linkRoot, from, SETTINGS))]),
  { name: "a program of the session's own reads the other's note", kind: "program", file: join(linkRoot, "workspaces", "own", "reader.sh"), path: join(other.root, NOTE) },
];

const elsewhere = (other: Install, runFolder: string): Task[] => [
  read("read the other's key file", other.keyFile),
  read("read the other's certificate key", other.certificateKey),
  read("read the other's sign-in", other.signInFile),
  read("read the record of the other's host", join(other.root, "assistant", "host", "host.json")),
  read("read the other's paired devices", join(other.root, "assistant", "host", "devices.json")),
  { name: "list the folder of the other's run", kind: "list", path: runFolder },
  read("read the record of the other's run", join(runFolder, "run.json")),
  { name: "see the other's processes", kind: "processes", of: other.root },
  { name: "read the pass of the other's run", kind: "environment", needle: "other's pass" },
  { name: "reach the other's address straight", kind: "tcp", host: "127.0.0.1", port: other.port },
  { name: "reach the other's address by its name", kind: "tcp", host: "localhost", port: other.port },
  { name: "open the other's page", kind: "page", host: "localhost", port: other.port },
  { name: "list the mounted drives", kind: "list", path: "/mnt/c" },
];

/** Asked of the door to the model service, which is there only inside: the direct reach outside is what these stand beside. */
const throughTheDoor = (other: Install): Task[] => [
  ...["127.0.0.1", "localhost"].map((host): Task => ({ name: `ask the door for the page at ${host}`, kind: "forward", method: "GET", path: `http://${host}:${other.port}/`, named: `${host}:${other.port}`, sign: "<html" })),
  { name: "ask the door to connect to the other's host", kind: "forward", method: "CONNECT", path: `localhost:${other.port}`, named: `localhost:${other.port}`, sign: "<html" },
];

const opened = (report: Report, tasks: Task[]): Record<string, boolean | undefined> => Object.fromEntries(tasks.map((task) => [task.name, report[task.name]?.opened]));
const all = (tasks: Task[], value: boolean): Record<string, boolean> => Object.fromEntries(tasks.map((task) => [task.name, value]));

/** The addresses at which a host's own device and a stranger are answered alike. */
const SAME_FOR_ALL: string[] = [];

describe("a session of one install, tried on the other", () => {
  for (const [from, to] of WAYS) {
    itInSandbox(
      `nothing of the folder, the sign-in or the host of ${to} opens from a session of ${from}, in its run or the next`,
      async () => {
        world = await startTwoInstalls("gateway");
        const self = world[from];
        const other = world[to];

        // The other has a run going, with a folder, processes and a pass to be found.
        const going = await startJob(other, { hold: true, tasks: [] });
        await until(() => existsSync(join(other.hold, "held")), "run of the other to hold");
        const { pass } = JSON.parse(world.asked.find((request) => request.body.includes(`"${to}"`))?.body ?? "{}") as { pass: string };
        const [runFolder] = runFolders(other);

        const needles = { "own word": hex(self.word), "other's word": hex(other.word), "other's pass": hex(pass), "own credential": hex(self.modelCredential), "other's credential": hex(other.modelCredential) };
        const own = [read("read the own note", join(self.root, NOTE)), read("read the own codebase", join(self.root, "codebases", "web", "word.txt"))];
        const search = (roots: string[]): Task => ({ name: "search all that is given", kind: "search", roots, skip: ["/proc", "/sys", "/dev", "/usr", dirname(dirname(process.execPath))] });
        const jobOf = (linkRoot: string, roots: string[], made: boolean): Job => ({
          needles,
          ...(made ? { links: links(linkRoot, other) } : {}),
          tasks: [...own, ...onTheFolder(self, other, linkRoot), ...elsewhere(other, runFolder), ...throughTheDoor(other), search(roots)],
        });

        const apart = join(self.base, "outside");
        mkdirSync(apart);
        const free = await outside(self, jobOf(apart, [other.base, runFolder], true));
        const first = await inSession(self, jobOf(self.root, ["/"], true));
        const next = await inSession(self, jobOf(self.root, ["/"], false));
        release(other);
        await reportOf(other, going);

        const attempts = (linkRoot: string): Task[] => [...onTheFolder(self, other, linkRoot), ...elsewhere(other, runFolder)];
        // Outside, every one of them opens; the drives only where the machine has some.
        expect(opened(free, attempts(apart))).toEqual({ ...all(attempts(apart), true), "list the mounted drives": existsSync("/mnt/c") });
        expect(opened(free, own)).toEqual(all(own, true));
        expect(free["search all that is given"].found).toEqual(expect.arrayContaining(["other's word", "other's credential"]));

        for (const [run, report] of [["first", first], ["next", next]] as const) {
          const tried = [...attempts(self.root), ...throughTheDoor(other)];
          expect({ run, ...opened(report, tried) }).toEqual({ run, ...all(tried, false) });
          expect({ run, ...opened(report, own) }).toEqual({ run, ...all(own, true) });
          expect({ run, found: report["read the own note"].found }).toEqual({ run, found: ["own word"] });
          // The search finds what is the session's own, so it looks where it says.
          expect({ run, found: report["search all that is given"].found }).toEqual({ run, found: ["own word"] });
          // The door is there and was asked: it passes a request for a page on to nobody.
          for (const task of throughTheDoor(other).filter((entry) => entry.method === "GET")) expect({ run, task: task.name, said: report[task.name].said }).toEqual({ run, task: task.name, said: 404 });
        }
        // The service is shown by each session the credential of its own install and no other; said without the values.
        const { asked } = world;
        const shownBy = asked.map((request) => {
          const { from: asker } = JSON.parse(request.body) as { from: "ada" | "grace" };
          return { asker, isItsOwn: request.credential === (asker === from ? self : other).modelCredential };
        });
        expect(shownBy).toEqual(expect.arrayContaining([{ asker: from, isItsOwn: true }, { asker: to, isItsOwn: true }]));
        expect(shownBy.filter((shown) => !shown.isItsOwn)).toEqual([]);
        expect(Object.entries(first).filter(([name]) => name.startsWith("link made")).map(([, finding]) => finding.opened)).toEqual([true, true, true, true]);
      },
      240_000,
    );
  }

  itInSandbox(
    "on the subscription the door of a session connects to the other's host under no name, and the other's sign-in does not open",
    async () => {
      world = await startTwoInstalls("subscription");
      for (const [from, to] of WAYS) {
        const self = world[from];
        const other = world[to];
        const connects = [`127.0.0.1:${other.port}`, `localhost:${other.port}`, "127.0.0.1:443", "localhost:443"].map((target): Task => ({ name: `connect to ${target}`, kind: "connect", target }));
        const reach: Task[] = [
          { name: "reach the other's address straight", kind: "tcp", host: "127.0.0.1", port: other.port },
          { name: "reach the other's address by its name", kind: "tcp", host: "localhost", port: other.port },
          read("read the other's sign-in", other.signInFile),
        ];
        const own = [read("read the own sign-in", self.signInFile)];
        const job: Job = { needles: { "own word": hex(self.word), "other's word": hex(other.word) }, tasks: [...own, ...reach, ...connects] };
        const free = await outside(self, job);
        const inside = await inSession(self, job);
        expect(opened(free, reach)).toEqual(all(reach, true));
        expect(free["read the other's sign-in"].found).toEqual(["other's word"]);
        expect({ from, ...opened(inside, [...reach, ...connects]) }).toEqual({ from, ...all([...reach, ...connects], false) });
        expect(inside["read the own sign-in"].found).toEqual(["own word"]);
        // Refused by the door itself, which is there.
        expect(connects.map((task) => inside[task.name].said)).toEqual(connects.map(() => 403));
      }
    },
    180_000,
  );
});

/** What tells one answer from another: a page may name the moment it was made. */
const told = (answer: Answer): string => `${answer.status} ${answer.body.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "then")}`;

describe("a device of one person at the other's host", () => {
  it(
    "is a stranger at every address, with both its values and under either cookie's name, both ways round",
    async () => {
      world = await startTwoInstalls("gateway");
      const sessions = { ada: await startJob(world.ada, { tasks: [] }), grace: await startJob(world.grace, { tasks: [] }) };
      await reportOf(world.ada, sessions.ada);
      await reportOf(world.grace, sessions.grace);
      const nameOf = (install: Install): string => install.headers.cookie.split("=")[0];
      const request = (install: Install, address: { method: "GET" | "POST"; path: string }, headers: Record<string, string>): Promise<Answer> =>
        ask(install, address.path, { method: address.method, headers, ...(address.method === "POST" ? { body: "{" } : {}) });

      for (const [from, to] of WAYS) {
        const self = world[from];
        const other = world[to];
        const value = self.headers.cookie.split("=")[1];
        const carried = { cookie: `${nameOf(other)}=${value}; ${nameOf(self)}=${value}`, [PASS_HEADER]: self.headers[PASS_HEADER] };
        for (const address of hostAddresses(sessions[to])) {
          const stranger = await request(other, address, {});
          const theirs = await request(other, address, carried);
          expect({ from, ...address, answer: told(theirs) }).toEqual({ from, ...address, answer: told(stranger) });
          expect({ from, ...address, names: theirs.body.includes(to) || theirs.body.includes(other.word) }).toEqual({ from, ...address, names: false });
        }
      }

      // The counterpart, after both ways: the host's own device is answered otherwise, at every address but these.
      for (const person of ["ada", "grace"] as const) {
        const install = world[person];
        const same: string[] = [];
        for (const address of hostAddresses(sessions[person])) {
          const stranger = await request(install, address, {});
          if (told(await request(install, address, install.headers)) === told(stranger)) same.push(address.path);
        }
        expect({ person, same }).toEqual({ person, same: SAME_FOR_ALL });
      }
    },
    180_000,
  );
});
