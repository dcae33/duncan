import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpsRequest } from "node:https";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, engineDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { hostAddresses, startServer, type ServeHandle } from "../dashboard/server";
import { PERSON_STYLE } from "../dashboard/templates";
import { deskFolder } from "../host/desk";
import { openTerminalCode } from "../host/pairing";
import { PASS_HEADER, PASS_LINK_PATH, makeHostPass } from "../host/pass";
import { createSession, listSessions, updateSession } from "../host/sessions";
import { resolveHostPerson } from "../workspaces/part-settings";
import { builtCommand } from "./helpers/built-command";
import { makeCertificate } from "./helpers/certificates";
import { makeFakeClaude, type FakeClaude } from "./helpers/fake-claude";
import { itInSandbox, sandboxTestRoot } from "./helpers/sandbox-fixture";

/**
 * Whose host it is stands at the top of every page a person can write from, so that nobody writes in
 * another's; a stranger is told no name, and a host that names nobody is as it was.
 */

const NAME = "Ada Lovelace";

describe("the setting", () => {
  it("is nothing when it is not set, and the name without the spaces around it", () => {
    expect(resolveHostPerson(undefined)).toEqual({});
    expect(resolveHostPerson(null)).toEqual({});
    expect(resolveHostPerson("  Ada  ")).toEqual({ name: "Ada" });
    expect(resolveHostPerson("x".repeat(40))).toEqual({ name: "x".repeat(40) });
    // Signs outside the first plane are one sign each.
    expect(resolveHostPerson("𝒜".repeat(40))).toEqual({ name: "𝒜".repeat(40) });
    expect(resolveHostPerson("<b>Ada & Co</b>")).toEqual({ name: "<b>Ada & Co</b>" });
  });

  it.each([
    ["a heart", "Ada \u2764\ufe0f"],
    ["a family", "\ud83d\udc69\u200d\ud83d\udc69\u200d\ud83d\udc67"],
    ["a flag of joined signs", "\ud83c\udff3\ufe0f\u200d\ud83c\udf08"],
    ["a person's work, with a skin tone", "\ud83d\udc68\ud83c\udffd\u200d\u2695\ufe0f"],
    ["a Persian name with the sign that keeps letters apart", "\u0639\u0644\u06cc\u200c\u0631\u0636\u0627"],
    ["a name of India with the joiner", "\u0915\u094d\u200d\u0937"],
  ])("takes a name with %s", (_case, value) => {
    expect(resolveHostPerson(value)).toEqual({ name: value });
  });

  it.each([
    ["an empty sign of the Braille signs", "\u2800", "shows nothing"],
    ["such signs and spaces", "\u2800 \u2800", "shows nothing"],
    ["marks that stand on no letter", "\u0301\u0301", "shows nothing"],
    ["a joiner between Latin letters, which looks like the name without it", "A\u200dda", "holds signs that are not seen"],
    ["a joiner at its end", "\u0639\u0644\u06cc\u200c", "holds signs that are not seen"],
    ["two joiners in a row", "\u0639\u200c\u200c\u0644", "holds signs that are not seen"],
    ["the mark of an emoji's look after a letter", "Ada\ufe0f", "holds signs that are not seen"],
    ["empty", "", "is empty"],
    ["only spaces", "   ", "is empty"],
    ["too long", "x".repeat(41), "is longer than 40 signs"],
    ["with a new line", "Ada\nLovelace", "holds signs that are not seen"],
    ["with a sign of no width", "Ada\u200b", "holds signs that are not seen"],
    ["with a sign that turns the reading", "Ada\u202eecalevoL", "holds signs that are not seen"],
    ["a sign that shows as nothing", "\u3164", "holds signs that are not seen"],
    ["not a text", 7, "is not a text"],
  ])("is refused when it is %s", (_case, value, said) => {
    expect(resolveHostPerson(value)).toEqual({ problem: expect.stringContaining(`hostPerson in config.json ${said}`) as string });
  });
});

const hashOf = (text: string): string => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;

describe("the pages of a host", () => {
  let handle: ServeHandle | undefined;
  let session: string;
  let vendorFolder: string;

  beforeEach(async () => {
    TEST_ROOT = await mkdtemp(join(tmpdir(), "host-person-"));
    const project = join(TEST_ROOT, "domains", "it", "projects", "alpha");
    mkdirSync(join(project, "state"), { recursive: true });
    mkdirSync(join(project, "knowledge"), { recursive: true });
    writeFileSync(join(project, "project.md"), "# alpha\n\nThe alpha project.\n");
    writeFileSync(join(project, "state", "meta.yaml"), "version: 2\nlastUpdated: ''\nactiveMilestones: []\n");
    writeFileSync(join(project, "knowledge", "topic.md"), "---\ntitle: Topic\n---\n\nHow it works.\n");
    mkdirSync(join(TEST_ROOT, "assistant", "what-changed", "alpha", "page"), { recursive: true });
    writeFileSync(join(TEST_ROOT, "assistant", "what-changed", "alpha", "page", "index.html"), "<!doctype html><html><head><title>Changed</title></head><body>as its file holds it</body></html>");
    vendorFolder = join(TEST_ROOT, "vendor");
    const desk = deskFolder(TEST_ROOT, vendorFolder);
    mkdirSync(desk, { recursive: true });
    writeFileSync(join(desk, "desk-1.jsonl"), `${JSON.stringify({ type: "user", timestamp: new Date().toISOString(), message: { content: "Tidy the notes." } })}\n`);
    utimesSync(join(desk, "desk-1.jsonl"), new Date(), new Date());
    session = createSession(TEST_ROOT, { project: "alpha", firstWords: "Fix the totals." }).id;
    // One waits for the person, so every page carries the mark under the line.
    const waiting = createSession(TEST_ROOT, { project: null, firstWords: "Wait." }).id;
    updateSession(TEST_ROOT, waiting, (record) => ({ ...record, state: "waiting-for-person" }));
  });

  afterEach(async () => {
    await handle?.close();
    handle = undefined;
    await rm(TEST_ROOT, { recursive: true, force: true });
  });

  const devices = {
    list: () => ({ devices: [] }),
    newFor: () => [],
    openCode: () => ({}),
    remove: () => false,
    refusals: { unseen: () => ({ count: 1, addresses: ["192.168.0.9"] }), seen: () => {}, note: () => {} },
  } as unknown as NonNullable<Parameters<typeof startServer>[1]>["devices"];

  interface Page {
    html: boolean;
    body: string;
    policy: string;
  }

  /** Every address of the server's list that a browser reads, as a host with this name or none answers it. */
  async function pagesOf(person: string | undefined): Promise<Map<string, Page>> {
    await handle?.close();
    handle = await startServer(0, { pass: makeHostPass(), vendorFolder, devices, ...(person === undefined ? {} : { person }) });
    const paths = [...hostAddresses(session).filter((entry) => entry.method === "GET").map((entry) => entry.path.replace(`/desk/${session}`, "/desk/desk-1")), "/knowledge/alpha?q=works"];
    const pages = new Map<string, Page>();
    for (const path of paths) {
      if (path === "/events" || path.endsWith("/stream")) continue;
      const answer = await fetch(`http://127.0.0.1:${handle.port}${path}`);
      pages.set(path, { html: String(answer.headers.get("content-type")).startsWith("text/html"), body: await answer.text(), policy: String(answer.headers.get("content-security-policy")) });
    }
    return pages;
  }

  /** The pages of the list that take no name: the page of what changed is its file, the link's page is not yet the person's. */
  const NAMELESS = ["/what-changed/alpha/page", PASS_LINK_PATH];
  const named = (): string[] => ["/", "/index.html", "/alpha.html", "/cards/alpha/m1", "/timeline/alpha/m1", "/knowledge/alpha", "/knowledge/alpha?q=works", "/knowledge/alpha/topic", "/rules", "/devices", `/sessions/${session}`, "/desk/desk-1"];

  it("says the name first on each page of the server's list and at the end of its tab's title, under a policy that lets its rules be", async () => {
    const pages = await pagesOf(NAME);
    const html = [...pages].filter(([, page]) => page.html).map(([path]) => path);
    expect(html.sort()).toEqual([...named(), ...NAMELESS.filter((path) => pages.get(path)?.html)].sort());
    for (const path of named()) {
      const { body, policy } = pages.get(path) as Page;
      expect({ path, first: body.includes(`<div class="wrap"><p class="host-person">Host of ${NAME}</p>`) }).toEqual({ path, first: true });
      expect({ path, title: / · Ada Lovelace<\/title>/.test(body) }).toEqual({ path, title: true });
      expect({ path, once: body.split("Host of ").length }).toEqual({ path, once: 2 });
      expect({ path, mark: body.indexOf('id="waiting-mark"') > body.indexOf("Host of ") }).toEqual({ path, mark: true });
      const styles = [...body.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((match) => match[1]);
      expect({ path, rules: styles.join("").includes(PERSON_STYLE) }).toEqual({ path, rules: true });
      expect({ path, allowed: styles.filter((style) => !policy.includes(hashOf(style))) }).toEqual({ path, allowed: [] });
    }
    for (const path of NAMELESS) expect({ path, said: pages.get(path)?.body.includes(NAME) }).toEqual({ path, said: false });
  });

  it("is, without a name, the page as drawn: a name adds its line, its title's end and its rules, and nothing else", async () => {
    const without = await pagesOf(undefined);
    const withName = await pagesOf(NAME);
    for (const path of named()) {
      // The moment a page was made differs between the two.
      const settled = (body: string): string => body.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "then");
      const bare = settled((without.get(path) as Page).body);
      const stripped = settled((withName.get(path) as Page).body).replace(`<p class="host-person">Host of ${NAME}</p>`, "").replace(` · ${NAME}</title>`, "</title>").replace(PERSON_STYLE, "");
      expect({ path, body: stripped }).toEqual({ path, body: bare });
      expect({ path, line: bare.includes("host-person\">") }).toEqual({ path, line: false });
    }
  });

  it("shows a name with marks of HTML as text", async () => {
    const pages = await pagesOf('<i>"A" & $&</i>');
    for (const path of named()) {
      const { body } = pages.get(path) as Page;
      expect({ path, line: body.includes("Host of &lt;i&gt;&quot;A&quot; &amp; $&amp;&lt;/i&gt;</p>"), title: body.includes("&lt;i&gt;&quot;A&quot; &amp; $&amp;&lt;/i&gt;</title>"), raw: body.includes("<i>\"A\"") }).toEqual({ path, line: true, title: true, raw: false });
    }
  });
});

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

async function until(condition: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const end = Date.now() + 30_000;
  while (!(await condition())) {
    if (Date.now() > end) throw new Error(`no ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

interface Install {
  root: string;
  port: number;
  authority: string;
  hold: string;
  fake: FakeClaude;
  headers: Record<string, string>;
}

describe("two hosts of two installs side by side", () => {
  const children: ChildProcess[] = [];

  afterEach(async () => {
    for (const child of children.splice(0)) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const gone = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      const killed = setTimeout(() => child.kill("SIGKILL"), 5_000);
      await gone;
      clearTimeout(killed);
    }
  });

  /** An install of its own with its own name, port, certificate, model setting, limit and number at once, and a host started on it. */
  async function host(base: string, person: string, own: { atOnce: number; limit: number; model: string }): Promise<Install> {
    const root = join(base, person, "install");
    const apart = join(base, person, "apart");
    const scratch = join(root, ".ai", "scratch");
    const hold = join(scratch, "hold");
    const project = join(root, "domains", "it", "projects", `of-${person}`);
    for (const folder of [apart, hold, join(base, person, "home"), join(project, "state"), join(scratch, "path")]) mkdirSync(folder, { recursive: true });
    writeFileSync(join(project, "project.md"), `# of-${person}\n`);
    writeFileSync(join(project, "state", "meta.yaml"), "version: 2\nlastUpdated: ''\nactiveMilestones: []\n");
    const fake = makeFakeClaude(scratch);
    // The host finds the stand-in on its path, and it holds each run so that both can be counted.
    writeFileSync(join(scratch, "path", "claude"), `#!/bin/sh\nexport FAKE_HOLD='${hold}'\nexec '${fake.program}' "$@"\n`);
    chmodSync(join(scratch, "path", "claude"), 0o755);
    const credentialFile = join(apart, "credential");
    writeFileSync(credentialFile, `invented-key-of-${person}`, { mode: 0o600 });
    const certificate = makeCertificate(apart);
    const port = await freePort();
    writeFileSync(join(root, "config.json"), JSON.stringify({ hostPerson: person, hostSessionsAtOnce: own.atOnce, hostNetwork: { name: "duncan.test", address: "127.0.0.1", port, ...certificate }, models: { signIn: "key", credentialFile, names: { standard: own.model } } }));
    writeFileSync(join(root, "spending-limit.yaml"), `month: 50\nday: 20\nsession: ${own.limit}\n`);
    let said = "";
    const child = spawn(process.execPath, [builtCommand(), "serve"], {
      cwd: tmpdir(),
      env: { PATH: `${join(scratch, "path")}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: join(base, person, "home"), DUNCAN_ROOT: root },
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    child.stderr?.on("data", (chunk: Buffer) => (said += chunk.toString()));
    await until(() => said.includes("for paired devices"), `host of ${person}: ${said}`);
    return { root, port, authority: readFileSync(certificate.certificateFile, "utf-8"), hold, fake, headers: {} };
  }

  function ask(install: Install, path: string, body?: unknown): Promise<{ status: number; body: string; headers: Record<string, string | string[] | undefined> }> {
    return new Promise((resolve, reject) => {
      const text = body === undefined ? undefined : JSON.stringify(body);
      const sent = httpsRequest(
        { host: "127.0.0.1", port: install.port, path, servername: "duncan.test", ca: install.authority, agent: false, method: text === undefined ? "GET" : "POST", headers: { host: `duncan.test:${install.port}`, ...install.headers, ...(text === undefined ? {} : { origin: `https://duncan.test:${install.port}`, "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) }) } },
        (response) => {
          let answer = "";
          response.on("data", (chunk: Buffer) => (answer += chunk.toString()));
          response.on("end", () => resolve({ status: response.statusCode ?? 0, body: answer, headers: response.headers }));
        },
      );
      sent.on("error", reject);
      sent.end(text);
    });
  }

  async function paired(install: Install, device: string): Promise<void> {
    const answer = await ask(install, "/pair", { code: openTerminalCode(install.root, new Date()).code, name: device });
    expect(answer.status).toBe(200);
    install.headers = { cookie: String(answer.headers["set-cookie"]).split(";")[0], [PASS_HEADER]: (JSON.parse(answer.body) as { second: string }).second };
  }

  itInSandbox(
    "each answers with its own name, sessions, devices, model, limit and number at once",
    async () => {
      const base = sandboxTestRoot("two-named");
      const ada = await host(base, "ada", { atOnce: 1, limit: 1.25, model: "model-of-ada" });
      const grace = await host(base, "grace", { atOnce: 2, limit: 2.5, model: "model-of-grace" });
      const strangers = [await ask(ada, "/"), await ask(grace, "/")];
      for (const stranger of strangers) expect(stranger.status).toBe(401);
      expect(strangers[0].body).toBe(strangers[1].body);
      expect(JSON.stringify(strangers)).not.toMatch(/ada|grace|Host of/);

      await paired(ada, "phone of ada");
      await paired(grace, "phone of grace");
      expect(`${ada.headers.cookie.split("=")[0]} ${grace.headers.cookie.split("=")[0]}`).not.toMatch(/ada|grace/);
      for (const install of [ada, grace]) {
        for (const words of ["first", "second"]) {
          const answer = await ask(install, "/api/session-start", { project: null, words: `The ${words} words for ${install.root.split("/").at(-2)}.` });
          expect(answer.status).toBe(200);
        }
      }
      // Each run has its own sandbox and so may have the number of another: the calls are counted, not the holding files.
      await until(() => existsSync(ada.hold) && ada.fake.calls().length === 1 && grace.fake.calls().length === 2, "runs held");
      const states = (install: Install): string[] => listSessions(install.root).sessions.map((record) => record.state).sort();
      expect(states(ada)).toEqual(["running", "waiting-turn"]);
      expect(states(grace)).toEqual(["running", "running"]);

      for (const [install, person, other, limit] of [[ada, "ada", "grace", "1.25"], [grace, "grace", "ada", "2.5"]] as const) {
        const first = (await ask(install, "/")).body;
        expect(first).toContain(`<p class="host-person">Host of ${person}</p>`);
        expect(first).toContain(`words for ${person}`);
        expect(first).toContain(`model-of-${person}`);
        expect(first).toContain(`of-${person}`);
        expect(first).not.toContain(`words for ${other}`);
        expect(first).not.toContain(`of-${other}`);
        const devices = (await ask(install, "/devices")).body;
        expect(devices).toContain(`phone of ${person}`);
        expect(devices).not.toContain(`phone of ${other}`);
        const { argv } = install.fake.calls()[0];
        expect(argv[argv.indexOf("--model") + 1]).toBe(`model-of-${person}`);
        expect(argv[argv.indexOf("--max-budget-usd") + 1]).toBe(limit);
      }
    },
    90_000,
  );

  it("does not start with a name it cannot show, and says which setting", async () => {
    const root = sandboxTestRoot("bad-name");
    mkdirSync(join(root, "domains", "it", "projects"), { recursive: true });
    writeFileSync(join(root, "config.json"), JSON.stringify({ hostPerson: "x".repeat(41) }));
    const child = spawn(process.execPath, [builtCommand(), "serve"], { cwd: tmpdir(), env: { PATH: process.env.PATH, HOME: root, DUNCAN_ROOT: root }, stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    let said = "";
    child.stderr?.on("data", (chunk: Buffer) => (said += chunk.toString()));
    const code = await Promise.race([new Promise((resolve) => child.once("exit", resolve)), new Promise((resolve) => setTimeout(() => resolve("still running"), 10_000))]);
    expect(code).toBe(78);
    expect(said).toContain("hostPerson in config.json is longer than 40 signs");
    expect(existsSync(join(root, "assistant", "host", "host.json"))).toBe(false);
    rmSync(root, { recursive: true, force: true });
  }, 20_000);
});
