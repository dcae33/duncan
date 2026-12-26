import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request, type IncomingHttpHeaders } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, engineDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { hostAddresses, startServer, type ServeHandle } from "../dashboard/server";
import type { HostRuns } from "../host/runs";
import { createSession } from "../host/sessions";
import { strangerAnswer, type Asker, type WhoAsks } from "../host/who-asks";

/**
 * Every address of the host asks who it is, with a way in given in code: it says yes or it says
 * nobody. The addresses are the server's own list, so one added and left out of the check fails here.
 */

/** The host names its person, and a stranger must not learn the name. */
const PERSON = "Marmaduke Quill";
const DEVICE: Asker = { id: "stand-in", name: "a test device" };
const NOT_PAIRED = strangerAnswer("<p>Not paired.</p>", "p { margin: 0; }", "");
const INVENTED = ["/no-such-address", "/api/no-such-write", "/scripts/no-such-script.js", "/sessions/0123456789abcdef0123456789abcdef", "/%2e%2e/secret", "/pair-not"];

let known = true;
let handle: ServeHandle;
let session: string;
const started: unknown[] = [];

const who: WhoAsks = {
  everyAddress: true,
  asks: () => (known ? DEVICE : undefined),
  mayChange: () => (known ? DEVICE : undefined),
  ownAddress: () => false,
  stranger: NOT_PAIRED,
  refusal: "not a paired device",
  hold: () => ({ stillHeld: () => known, release: () => {} }),
};

const runs = {
  start: (given: unknown) => {
    started.push(given);
    return { refused: "no session in this test" };
  },
  newSessionClass: () => ({ modelClass: "standard", fixed: false }),
} as unknown as HostRuns;

beforeAll(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "serve-stranger-"));
  const project = join(TEST_ROOT, "domains", "it", "projects", "alpha");
  await mkdir(join(project, "state"), { recursive: true });
  await writeFile(join(project, "project.md"), "# alpha\n\nThe alpha project.\n");
  await writeFile(join(project, "state", "meta.yaml"), "version: 2\nlastUpdated: ''\nactiveMilestones: []\n");
  session = createSession(TEST_ROOT, { project: "alpha", firstWords: "the marmalade words" }).id;
  handle = await startServer(0, { who, runs, person: PERSON });
});
afterAll(async () => {
  await handle.close();
  await rm(TEST_ROOT, { recursive: true, force: true });
});
beforeEach(() => (known = true));

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

/** Ask an address; a stream answers with its head and is left at once. */
function ask(path: string, method = "GET", headers: Record<string, string> = {}, body?: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const length = body === undefined ? {} : { "content-length": String(Buffer.byteLength(body)) };
    const sent = request({ host: "127.0.0.1", port: handle.port, path, method, headers: { ...headers, ...length }, agent: false }, (response) => {
      const answer: Answer = { status: response.statusCode ?? 0, headers: response.headers, body: "" };
      if (String(response.headers["content-type"]).startsWith("text/event-stream")) {
        response.destroy();
        resolve(answer);
        return;
      }
      response.on("data", (chunk: Buffer) => (answer.body += chunk.toString()));
      response.on("end", () => resolve(answer));
    });
    sent.on("error", reject);
    sent.end(body);
  });
}

const addresses = (): { method: string; path: string }[] => [
  ...hostAddresses(session),
  ...INVENTED.flatMap((path) => [{ method: "GET", path }, { method: "POST", path }]),
  { method: "PUT", path: "/" },
  { method: "OPTIONS", path: "/api/session-start" },
  { method: "DELETE", path: "/host/sessions" },
];
const sendTo = ({ method, path }: { method: string; path: string }): Promise<Answer> =>
  ask(path, method, method === "GET" ? {} : { "content-type": "application/json" }, method === "GET" ? undefined : "{}");
const withoutDate = ({ date, ...headers }: IncomingHttpHeaders): IncomingHttpHeaders => headers;

describe("the list of addresses", () => {
  it("holds the pages, the reads, the streams, the scripts and every write", () => {
    const paths = hostAddresses(session).map((entry) => `${entry.method} ${entry.path}`);
    for (const expected of ["GET /", "GET /events", "GET /host/sessions", "GET /host/waiting", `GET /host/sessions/${session}/stream`, `GET /sessions/${session}`, "GET /rules", "GET /scripts/session.js", "GET /scripts/first-page.js", "GET /open", "POST /api/claim-task", "POST /api/session-start", "POST /api/session-ask", "POST /api/session-answer-step"]) {
      expect(paths).toContain(expected);
    }
  });
});

describe("nobody known", () => {
  it("gets one page, one status and one set of headers, whatever was asked, byte for byte but for the date", async () => {
    known = false;
    for (const address of addresses()) {
      const answer = await sendTo(address);
      expect({ address, status: answer.status, headers: withoutDate(answer.headers), body: answer.body }).toEqual({
        address,
        status: NOT_PAIRED.status,
        headers: { ...NOT_PAIRED.headers },
        body: NOT_PAIRED.body,
      });
      expect({ address, named: JSON.stringify([answer.headers, answer.body]).includes(PERSON) }).toEqual({ address, named: false });
    }
    expect(started).toEqual([]);
  });

  it("gets it whatever name, origin or pass the request claims", async () => {
    known = false;
    for (const headers of [{ host: "elsewhere.example" }, { cookie: "duncan-host-pass=x" }, { origin: "http://elsewhere.example" }] as Record<string, string>[]) {
      expect((await ask("/host/sessions", "GET", headers)).body).toBe(NOT_PAIRED.body);
    }
  });

  it("does not stop the host with an address no program can read", async () => {
    known = false;
    for (const path of ["//[", "//%", "http://[", "*"]) {
      await new Promise<void>((resolve) => {
        const socket = connect(handle.port, "127.0.0.1", () => socket.end(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`));
        socket.on("data", () => {});
        socket.on("error", () => resolve());
        socket.on("close", () => resolve());
      });
    }
    expect((await ask("/")).status).toBe(401);
    known = true;
    expect((await ask("//[")).status).toBeGreaterThanOrEqual(400);
    expect((await ask("/")).status).toBe(200);
  });
});

describe("a known device", () => {
  it("is answered at every address as itself, and never with the stranger's page", async () => {
    for (const address of addresses()) {
      const answer = await sendTo(address);
      expect({ address, stranger: answer.status === 401 || answer.body === NOT_PAIRED.body }).toEqual({ address, stranger: false });
    }
  });

  it("is told on every answer to keep no copy", async () => {
    for (const address of addresses()) {
      const answer = await sendTo(address);
      expect({ address, keeps: answer.headers["cache-control"] }).toEqual({ address, keeps: "no-store" });
    }
  });

  it("starts a session in its own name, with no cookie read behind the way in", async () => {
    started.length = 0;
    await ask("/api/session-start", "POST", { "content-type": "application/json" }, JSON.stringify({ project: null, words: "go" }));
    expect(started).toEqual([{ project: null, words: "go", device: DEVICE }]);
  });

  it("still refuses another site's page at a write", async () => {
    const answer = await ask("/api/session-start", "POST", { "content-type": "application/json", origin: "http://elsewhere.example" }, "{}");
    expect(answer.status).toBe(403);
  });
});
