import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { treeRoot } from "./helpers/install-fixture";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, engineDir: treeRoot, domain: "it", projectsDir: join(TEST_ROOT, "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { startServer, type ServeHandle } from "../dashboard/server";
import { loadRulesView, renderRulesPage } from "../dashboard/rules-view";
import { RULES_EVENTS_FILE, type RuleEventKind } from "../rules/events";
import { noteRule } from "../rules/follow";
import { RULES_SETTINGS_FILE } from "../rules/settings";

const NOW = new Date("2026-12-16T12:00:00.000Z");
const places = () => ({ rootDir: TEST_ROOT, engineDir: treeRoot });

function keepRule(name: string, level: string, extra = "", line = `The line of ${name}.`): void {
  writeFileSync(join(TEST_ROOT, "workspaces", "home", "memory", "rules", `${name}.md`), `---\nname: ${name}\nrule: ${line}\nlevel: ${level}\n${extra}given-by: operator\ngiven-on: 2026-12-01\n---\n\nWhy.\n`);
}
const html = (holds = true): string => renderRulesPage(loadRulesView(places(), { now: NOW, probe: () => ({ holds, why: holds ? "it refused" : "the hook's script is not there" }) }));
/** The row of one rule, its marks taken away. */
function row(page: string, name: string): string {
  const found = page.split('<div class="rule"').find((part) => part.startsWith(` data-rule="home/${name}"`)) ?? "";
  return found.slice(found.indexOf(">") + 1, found.indexOf("</dl>")).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

beforeEach(() => {
  TEST_ROOT = mkdtempSync(join(tmpdir(), "serve-rules-"));
  for (const folder of ["workspaces/home/memory/rules", "assistant/rules", "projects"]) mkdirSync(join(TEST_ROOT, folder), { recursive: true });
  writeFileSync(join(TEST_ROOT, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
  keepRule("plain-page", "moment", 'when: { changes: ["*.html"] }\n');
  keepRule("be-short", "always");
});
afterEach(() => rmSync(TEST_ROOT, { recursive: true, force: true }));

function aWeek(): void {
  const events: string[] = [];
  const event = (rule: string, kind: RuleEventKind, date: number, place = "home"): void => void events.push(JSON.stringify({ at: `2026-12-${date}T10:00:00.000Z`, kind, rule, place, step: "Edit", session: "s1" }));
  for (const date of [10, 11, 12]) event("plain-page", "said", date);
  event("git-is-the-persons", "refused", 11, "engine");
  writeFileSync(join(TEST_ROOT, RULES_EVENTS_FILE), `${events.join("\n")}\n{cut\n`);
  for (const date of [13, 14]) noteRule({ rule: "plain-page", what: "broken" }, places(), new Date(`2026-12-${date}T10:00:00.000Z`));
  noteRule({ rule: "be-short", what: "in-the-way" }, places(), new Date("2026-12-14T10:00:00.000Z"));
}

describe("the page of the rules", () => {
  it("shows for each rule what it did in the past weeks, what code saw and what a person said apart", () => {
    aWeek();
    const page = html();
    expect(row(page, "plain-page")).toBe("The line of plain-page. plain-page · last spoke 2026-12-12 Applied 3 Said 3 Broken 2 0 by code 2 by you In the way 0");
    expect(row(page, "be-short")).toBe("The line of be-short. be-short Applied n/a Said n/a Broken 0 In the way 1 1 by you");
    keepRule("say-it-plainly", "always", "for: main-session\n");
    expect(row(html(), "say-it-plainly")).toMatch(/^The line of say-it-plainly\. say-it-plainly · for the main session alone Applied n\/a /);
    for (const heading of ["Checked by code", "Said when they apply", "Always present", "The product"]) expect(page).toContain(heading);
    expect(page).toContain("Holding</span> The checked rules hold on this install");
  });

  it("lists what the figures propose with its reason, and what they cannot show", () => {
    aWeek();
    const page = html();
    expect(page).toContain('<a href="#look">2 things to look at</a>');
    expect(page).toMatch(/<b>plain-page<\/b> .*Could be held more strongly<\/span><br>Broken 2 times in the past 4 weeks after it was said\./);
    expect(page).toContain("A person called it in the way once.");
    expect(page).toContain("is not counted, and what was answered to its question is not told to the hook.");
    expect(page).toContain("1 line of the record could not be read and is not counted.");
  });

  it("names at its top the rules that are off, a host that does not hold them, and a file that could not be read", () => {
    writeFileSync(join(TEST_ROOT, RULES_SETTINGS_FILE), "off: [plain-page]\n");
    writeFileSync(join(TEST_ROOT, "workspaces", "home", "memory", "rules", "broken.md"), "no rule");
    const page = html(false);
    const top = page.slice(0, page.indexOf("Checked by code"));
    expect(top).toContain("Off</span> <b>plain-page</b>. It holds nothing here");
    expect(top).toContain("Not holding</span> the checked rules hold nothing here: the hook's script is not there.");
    expect(top).toContain("workspaces/home/memory/rules/broken.md");
    expect(row(page, "plain-page")).toContain("The line of plain-page. off");
  });

  it("says that nothing spoke yet on an install with no event, and still shows the rules", () => {
    const page = html();
    expect(page).toContain("No rule has spoken on this install yet.");
    expect(row(page, "plain-page")).toContain("has not spoken yet Applied 0 Said 0 Broken 0 In the way 0");
  });

  it("shows a script in a rule's line as text", () => {
    keepRule("loud", "always", "", "'<script>alert(1)</script> & more'");
    const page = html();
    expect(page).not.toContain("<script>");
    expect(page).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &amp; more");
  });
});

it("is served at its own address and only there", async () => {
  const handle: ServeHandle = await startServer(0, { vendorFolder: join(TEST_ROOT, "vendor") });
  try {
    const served = await fetch(`http://127.0.0.1:${handle.port}/rules`);
    expect(served.status).toBe(200);
    expect(await served.text()).toContain("<h1>Rules</h1>");
    expect((await fetch(`http://127.0.0.1:${handle.port}/rules/deep`)).status).toBe(404);
    expect((await fetch(`http://127.0.0.1:${handle.port}/rules`, { method: "POST" })).status).not.toBe(200);
  } finally {
    await handle.close();
  }
});
