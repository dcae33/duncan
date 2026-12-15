import { appendFileSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { deskPageStyleElement } from "../dashboard/desk-view";
import { startServer, type ServeHandle } from "../dashboard/server";
import { sessionPagePolicy } from "../dashboard/session-text";
import { deskFolder } from "../host/desk";
import { makeHostPass, type HostPass } from "../host/pass";
import { openLink } from "./helpers/open-link";

/** A desk session's page: read through the same drawing as a session of the host, and only read. */

let handle: ServeHandle;
let pass: HostPass;
let vendorFolder: string;

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "serve-desk-pages-"));
  mkdirSync(join(TEST_ROOT, "domains", "it", "projects"), { recursive: true });
  vendorFolder = join(TEST_ROOT, "vendor");
  pass = makeHostPass();
  handle = await startServer(0, { pass, vendorFolder });
});

afterEach(async () => {
  await handle.close();
  await rm(TEST_ROOT, { recursive: true, force: true });
});

const get = async (path: string): Promise<{ status: number; headers: Headers; body: string }> => {
  const answer = await fetch(`http://127.0.0.1:${handle.port}${path}`);
  return { status: answer.status, headers: answer.headers, body: await answer.text() };
};

const minutesAgo = (minutes: number): Date => new Date(Date.now() - minutes * 60_000);
const record = (type: string, content: unknown): string => `${JSON.stringify({ type, timestamp: minutesAgo(30).toISOString(), message: { content } })}\n`;

function transcript(id: string, lines: string[], folder = deskFolder(TEST_ROOT, vendorFolder), changed = minutesAgo(3)): string {
  mkdirSync(folder, { recursive: true });
  const path = join(folder, `${id}.jsonl`);
  writeFileSync(path, lines.join(""));
  utimesSync(path, changed, changed);
  return path;
}

const CONVERSATION = [
  record("user", "Tidy the <b>notes</b>."),
  record("assistant", [{ type: "text", text: "## Done\n\n- one\n- two" }]),
  record("assistant", [{ type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "<img src=x onerror=alert(1)>.md" } }]),
  record("user", [{ type: "tool_result", tool_use_id: "toolu_1", content: "<script>alert(1)</script>" }]),
];

describe("a desk session's page", () => {
  it("shows the conversation in order, each step a line that opens, everything as text", async () => {
    transcript("desk-1", CONVERSATION);
    const { status, body } = await get("/desk/desk-1");
    expect(status).toBe(200);
    expect(body).toContain('<p class="sent-text"><span class="text-line">Tidy the &lt;b&gt;notes&lt;/b&gt;.</span></p>');
    expect(body).toContain("<h4>Done</h4><ul><li>one</li><li>two</li></ul>");
    expect(body).toContain('<details class="item step" id="step-toolu_1"');
    expect(body).toContain('<span class="text-line">&lt;img src=x onerror=alert(1)&gt;.md</span>');
    expect(body).toContain('<p class="muted part-label">Result</p><pre class="text-box">&lt;script&gt;alert(1)&lt;/script&gt;</pre>');
    expect(body.indexOf("Tidy the")).toBeLessThan(body.indexOf("<h4>Done</h4>"));
    expect(body.indexOf("<h4>Done</h4>")).toBeLessThan(body.indexOf('id="step-toolu_1"'));
  });

  it("says at its top that it was opened outside the console and can only be read here, and when it last changed", async () => {
    transcript("desk-1", CONVERSATION);
    const { body } = await get("/desk/desk-1");
    expect(body).toContain('<span class="pill">Read only</span>');
    expect(body).toContain("This session was opened outside the console, in a terminal, an editor or the vendor's own app. It can only be read here.");
    expect(body).toContain("last changed 3 minutes ago");
  });

  it("has no form, button, box or script, and nothing that sends", async () => {
    transcript("desk-1", CONVERSATION);
    const { body } = await get("/desk/desk-1");
    expect(body).not.toMatch(/<(form|button|textarea|input|select|script)\b/);
    expect(body).not.toMatch(/data-(decision|stop|go-on|take-back|answer)|<[^>]*\son[a-z]+=/);
  });

  it("finds no address for a write aimed at it", async () => {
    transcript("desk-1", CONVERSATION);
    const browser = await openLink(pass.link(`http://127.0.0.1:${handle.port}`));
    const post = (path: string, body: unknown): Promise<number> =>
      new Promise((resolve, reject) => {
        const sent = request({ host: "127.0.0.1", port: handle.port, path, method: "POST", headers: { host: `127.0.0.1:${handle.port}`, "content-type": "application/json", ...browser } }, (response) => {
          response.resume();
          response.on("end", () => resolve(response.statusCode ?? 0));
        });
        sent.on("error", reject);
        sent.end(JSON.stringify(body));
      });
    expect(await post("/desk/desk-1", { text: "Hello." })).toBe(405);
    expect(await post("/api/desk-send", { session: "desk-1", text: "Hello." })).toBe(404);
    expect(await post("/api/session-send", { session: "desk-1", text: "Hello." })).toBe(404);
  });

  it("reads one being written to as far as it is whole", async () => {
    const path = transcript("desk-1", CONVERSATION);
    appendFileSync(path, record("assistant", [{ type: "text", text: "Half written" }]).slice(0, 50));
    utimesSync(path, minutesAgo(1), minutesAgo(1));
    const { status, body } = await get("/desk/desk-1");
    expect(status).toBe(200);
    expect(body).not.toContain("Half written");
    expect(body).toContain("last changed 1 minute ago");
  });

  it("answers a transcript of another folder, an old one and a name that climbs out as a page that is not there", async () => {
    const other = deskFolder(join(TEST_ROOT, "elsewhere"), vendorFolder);
    transcript("theirs", CONVERSATION, other);
    transcript("old", CONVERSATION, deskFolder(TEST_ROOT, vendorFolder), new Date(Date.now() - 8 * 24 * 60 * 60 * 1000));
    for (const path of ["/desk/theirs", "/desk/old", `/desk/..%2F${other.split("/").at(-1) ?? ""}%2Ftheirs`, "/desk/..%2F..%2Fetc%2Fpasswd", "/desk/nope"]) {
      const { status, body } = await get(path);
      expect([path, status, body]).toEqual([path, 404, "Session not found"]);
    }
  });

  it("is sent with the policy, its style allowed by its hash", async () => {
    transcript("desk-1", CONVERSATION);
    const { headers, body } = await get("/desk/desk-1");
    expect(headers.get("content-security-policy")).toBe(sessionPagePolicy(deskPageStyleElement()));
    expect(headers.get("x-frame-options")).toBe("DENY");
    expect(/<style>([\s\S]*)<\/style>/.exec(body)?.[1]).toBe(deskPageStyleElement());
    expect(body).not.toMatch(/\sstyle="/);
  });
});
