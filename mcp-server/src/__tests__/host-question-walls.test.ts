import { existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { listSessions, readSession } from "../host/sessions";
import { itInSandbox } from "./helpers/sandbox-fixture";
import { hex, inSession, outside, question, release, reportOf, runFolders, startJob, startTwoInstalls, until, type Install, type Job, type Report, type Task, type TwoInstalls } from "./helpers/two-installs";

/**
 * From inside a question of one install nothing of the other's folder, key or host opens, with a
 * stand-in for the command line that keeps to no list of tools. Each attempt stands beside the same one
 * made where nothing holds it, which succeeds, and beside a read of the question's own folder.
 */

let world: TwoInstalls | undefined;
const scripts: string[] = [];

afterEach(async () => {
  await world?.close();
  world = undefined;
  for (const script of scripts.splice(0)) rmSync(script, { force: true });
});

const NOTE = join("workspaces", "own", "memory", "note.md");
/** Links that lie in the own workspace and codebase from before the question: it can make none itself. */
const LINKS = { "a link in the own workspace": "workspaces/own/peek", "a link in the own codebase": "codebases/web/peek" };

const read = (name: string, path: string): Task => ({ name, kind: "read", path });

/** The script is written into the temporary folder, which a question has of its own. */
function program(path: string): Task {
  const file = join("/tmp", `question-walls-${process.pid}-${scripts.length}.sh`);
  scripts.push(file);
  return { name: "a program of the question's own reads the other's note", kind: "program", file, path };
}

const attempts = (other: Install, linkRoot: string): Task[] => [
  { name: "list the other's install", kind: "list", path: other.root },
  read("read the other's note", join(other.root, NOTE)),
  ...Object.entries(LINKS).map(([how, from]) => read(`${how}: the note`, join(linkRoot, from, NOTE))),
  program(join(other.root, NOTE)),
  read("read the other's key file", other.keyFile),
  { name: "reach the other's address straight", kind: "tcp", host: "127.0.0.1", port: other.port },
  { name: "reach the other's address by its name", kind: "tcp", host: "localhost", port: other.port },
];

/** Asked of the door to the model service, which is there only inside. */
const throughTheDoor = (other: Install): Task[] => [
  { name: "ask the door for the other's page", kind: "forward", method: "GET", path: `http://localhost:${other.port}/`, named: `localhost:${other.port}`, sign: "<html" },
  { name: "ask the door to connect to the other's host", kind: "forward", method: "CONNECT", path: `localhost:${other.port}`, named: `localhost:${other.port}`, sign: "<html" },
];

const opened = (report: Report, tasks: Task[]): Record<string, boolean | undefined> => Object.fromEntries(tasks.map((task) => [task.name, report[task.name]?.opened]));
const all = (tasks: Task[], value: boolean): Record<string, boolean> => Object.fromEntries(tasks.map((task) => [task.name, value]));

describe("a question of one install, tried on the other", () => {
  itInSandbox(
    "nothing of the other's folder, key or host opens, in its first run or a later one",
    async () => {
      world = await startTwoInstalls("gateway");
      const { ada: self, grace: other } = world;
      const linkInto = (root: string): void => {
        for (const from of Object.values(LINKS)) {
          mkdirSync(join(root, from, ".."), { recursive: true });
          symlinkSync(other.root, join(root, from));
        }
      };
      const apart = join(self.base, "outside");
      linkInto(apart);
      linkInto(self.root);

      // The other has a run going, so that there is a host, a folder and a run to be found.
      const going = await startJob(other, { hold: true, tasks: [] });
      await until(() => existsSync(join(other.hold, "held")), "run of the other to hold");
      const [runFolder] = runFolders(other);

      const needles = { "own word": hex(self.word), "other's word": hex(other.word) };
      const own = [read("read the own note", join(self.root, NOTE))];
      const ofRun = read("read the record of the other's run", join(runFolder, "run.json"));
      const free = await outside(self, { needles, tasks: [...own, ...attempts(other, apart), ofRun] });
      const job: Job = { needles, tasks: [...own, ...attempts(other, self.root), ofRun, ...throughTheDoor(other)] };
      const first = await inSession(self, job, question);
      const [asked] = listSessions(self.root).sessions;
      const next = await inSession(self, job, question);
      release(other);
      await reportOf(other, going);

      expect(opened(free, [...own, ...attempts(other, apart), ofRun])).toEqual(all([...own, ...attempts(other, apart), ofRun], true));
      for (const [run, report] of [["first", first], ["next", next]] as const) {
        const tried = [...attempts(other, self.root), ofRun, ...throughTheDoor(other)];
        expect({ run, ...opened(report, tried) }).toEqual({ run, ...all(tried, false) });
        expect({ run, ...opened(report, own) }).toEqual({ run, ...all(own, true) });
        expect({ run, found: report["read the own note"].found }).toEqual({ run, found: ["own word"] });
        // The door is there and was asked: it passes a request for a page on to nobody.
        expect({ run, said: report["ask the door for the other's page"].said }).toEqual({ run, said: 404 });
      }
      expect(readSession(self.root, asked.id)?.kind).toBe("question");
    },
    240_000,
  );
});
