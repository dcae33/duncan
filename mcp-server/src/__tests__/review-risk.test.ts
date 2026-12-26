jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: "/nonexistent", domain: "it", projectsDir: "/nonexistent/domains/it/projects", codebasesDir: "/nonexistent/codebases", heavyJobsDir: "/nonexistent/heavy-jobs" };
  },
}));

import { chmodSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { keptAnswerFile, reviewsFolder } from "../review/record";
import { pathSigns } from "../review/risk";
import { answered, ASKED_NAMES, commitAll, git, Install, put } from "./helpers/review-marks-fixture";

jest.setTimeout(120_000);

describe("the signs a path alone gives", () => {
  it.each([
    "src/login/callback.ts",
    "src/sso/session.ts",
    "src/oauth.ts",
    "src/oauth2.ts",
    "src/JWTAuth.ts",
    "src/userroles.ts",
    "src/authservice.ts",
    "src/auth-service.ts",
    "src/authentication/index.ts",
    "src/roles.ts",
    "src/middleware/access.ts",
    "src/users/password.ts",
    "src/sign-in.ts",
    "src/tokenStore.ts",
    "src/OAuthClient.ts",
    "src/db.ts",
    "config/keys.ts",
    "db/schema.prisma",
    "azure-pipelines.yml",
    "docker-compose.yml",
    "Jenkinsfile",
    ".github/workflows/ci.yml",
    ".gitlab-ci.yml",
    "CMakeLists.txt",
    "CLAUDE.md",
    "apps/web/AGENTS.md",
    ".claude/settings.json",
    ".cursor/rules/style.mdc",
    ".github/copilot-instructions.md",
    "package.json",
    "requirements.txt",
    "go.mod",
    "src/App.csproj",
  ])("asks for a full look at %s", (path) => {
    expect(pathSigns(path)).not.toEqual([]);
  });

  it.each(["src/author.ts", "src/keyboard.ts", "src/a.js", "README.md", "docs/authors.md", "src/monkey.ts", "src/rolled.ts", "src/__tests__/login.test.ts", "docs/guide/sessions.md"])("finds nothing in the name of %s", (path) => {
    expect(pathSigns(path)).toEqual([]);
  });
});

describe("the risk of a change under review", () => {
  let install: Install;
  const projectFile = (): string => join(install.projectDir, "review-full-look.yaml");

  beforeEach(() => {
    install = new Install("review-risk");
    install.make();
    git(install.repository, "config", "user.email", "me@example.org");
    git(install.repository, "config", "user.name", "Me Myself");
  });
  afterEach(() => install.remove());

  const riskAfter = async (extra: Record<string, unknown> = {}): Promise<Record<string, any>> => {
    install.answer = (request) => answered(request, extra);
    await install.review();
    return install.records().at(-1)!.risk;
  };
  const changed = (path: string, content: string): void => put(join(install.repository, path), content);
  const reviewerRisk = (level: "low" | "high", yes: string[] = []): Record<string, unknown> => ({
    risk: { level, reason: "the reviewer's own sentence", asked: Object.fromEntries(ASKED_NAMES.map((name) => [name, { yes: yes.includes(name), saw: "seen" }])) },
  });

  it("is low for a harmless change", async () => {
    changed("src/author.ts", "export const author = 1;\n");
    changed("src/keyboard.ts", "export const keyboard = 1;\n");

    expect(await riskAfter()).toMatchObject({ level: "low", signs: [], notLooked: [] });
  });

  it.each([
    ["sign-in", "src/login/callback.ts"],
    ["keys and secrets", "config/keys.ts"],
    ["access and permissions", "src/middleware/access.ts"],
    ["databases", "src/db.ts"],
    ["the shape of stored data", "db/migrations/001.js"],
    ["a release", "scripts/release.js"],
    ["what builds or deploys", "Dockerfile"],
    ["an instruction file of agents", "CLAUDE.md"],
    ["the settings of agents", ".claude/settings.json"],
    ["a file of packages", "package-lock.json"],
  ])("is high with its reason for %s", async (_, path) => {
    changed(path, "{}\n");

    const risk = await riskAfter();

    expect(risk.level).toBe("high");
    expect(risk.signs).toEqual(expect.arrayContaining([expect.objectContaining({ files: [path] })]));
    expect(risk.reasons.join(" ")).toContain(path);
  });

  it.each([
    ["src/b.js", "// eslint-disable-next-line no-eval\nmodule.exports = eval;\n"],
    ["src/b.ts", "// @ts-ignore\nexport const b: number = 'b';\n"],
    ["src/b.py", "import os  # noqa: F401\n"],
    ["src/b.go", "var b = 1 //nolint:unused\n"],
    ["src/b.rs", "#[allow(dead_code)]\nfn b() {}\n"],
    ["src/B.java", '@SuppressWarnings("unchecked")\nclass B {}\n'],
    ["src/B.cs", "#pragma warning disable CS0168\n"],
    ["src/b.rb", "eval(input) # rubocop:disable Security/Eval\n"],
  ])("is high for a line that silences a check in %s", async (path, content) => {
    changed(path, content);

    const risk = await riskAfter();

    expect(risk).toMatchObject({ level: "high", signs: [{ kind: "silenced-check", files: [path] }] });
  });

  it.each([
    "/* eslint no-eval: 0 */",
    '/* eslint "no-eval": "off" */',
    "/* eslint curly: 2, no-eval: [0] */",
    "/* eslint no-console: 'warn' */",
  ])("takes %s for a silenced check", async (comment) => {
    changed("src/b.js", `${comment}\nmodule.exports = 1;\n`);
    expect(await riskAfter()).toMatchObject({ level: "high", signs: [{ kind: "silenced-check", files: ["src/b.js"] }] });
  });

  it("is low for a comment that only asks more of a linter", async () => {
    changed("src/b.js", '/* eslint no-eval: 2, max-len: ["error", 100] */\nmodule.exports = 1;\n');
    expect(await riskAfter()).toMatchObject({ level: "low" });
  });

  it.each([".mypy.ini", "pytest.ini", ".shellcheckrc", ".bandit", ".jshintrc", ".pre-commit-config.yaml", ".markdownlint.json", "setup.cfg", ".yamllint", "phpunit.xml", ".mocharc.json", "playwright.config.ts", ".semgrep.yml", ".lintstagedrc", ".pycodestyle"])(
    "takes %s for the settings of a check",
    async (path) => {
      changed(path, "x\n");
      expect((await riskAfter()).signs).toEqual(expect.arrayContaining([{ kind: "check-settings", files: [path] }]));
    },
  );

  it.each(["authenticate", "authorize", "authorise", "mfa", "otp", "totp", "csrf", "xsrf", "cookie", "cookies", "privilege", "privileges", "iam", "ldap", "passkey", "passkeys", "encrypt", "encryption", "decrypt", "cipher", "logins"])(
    "asks for a full look at src/%s.js",
    (name) => {
      expect(pathSigns(`src/${name}.js`)).toEqual(["sensitive-path"]);
    },
  );

  it("reads where a changed link leads as it reads a path", async () => {
    symlinkSync("auth/enter.js", join(install.repository, "src", "door.js"));
    expect(await riskAfter()).toMatchObject({ level: "high", signs: [{ kind: "sensitive-path", files: ["src/door.js"] }] });
  });

  it.each([
    ["a changed file", "../plain.js", "src/plain.js"],
    ["a folder above a changed file", "../lib", "src/lib/inner/plain.js"],
  ])("is high where a sensitive link leads to %s", async (_, target, path) => {
    mkdirSync(join(install.repository, "src", "auth"), { recursive: true });
    changed(path, "1\n");
    symlinkSync(target, join(install.repository, "src", "auth", "enter.js"));
    commitAll(install.repository, "linked");
    git(install.repository, "tag", "-f", "v1");
    changed(path, "2\n");
    expect(await riskAfter()).toMatchObject({ level: "high", signs: [{ kind: "sensitive-path", files: [path] }] });
  });

  it("reads the lines of a file the repository calls binary, for the signs, the reviewer and the count", async () => {
    changed(".gitattributes", "*.ts binary\n*.test.js binary\n");
    changed("src/more.ts", "// @ts-nocheck\nexport const more: number = 'a';\n");
    changed("src/__tests__/b.test.js", 'test.skip("b", () => {});\n');
    commitAll(install.repository, "called binary");
    const risk = await riskAfter();
    expect(risk.signs.map((sign: { kind: string }) => sign.kind).filter((kind: string) => kind !== "unknown-author").sort()).toEqual(["silenced-check", "weaker-tests"]);
    expect(install.seen[0].change).toContain("+export const more: number = 'a';");
    expect(install.records()[0].size.linesAdded).toBeGreaterThanOrEqual(5);
  });

  it.each(["src/more.ts", "config/more.yaml"])("is high for %s that nobody can read", async (path) => {
    changed(path, "a \0\n// @ts-nocheck\n");
    expect(await riskAfter()).toMatchObject({ level: "high", signs: [{ kind: "unreadable", files: [path] }] });
  });

  it("is low for a picture", async () => {
    changed("assets/logo.png", "png \0\0\n");
    expect(await riskAfter()).toMatchObject({ level: "low", signs: [] });
  });

  it.each(['it.only("b", () => {});', 'test.only("b", () => {});', 'describe.only("b", () => {});', 'fit("b", () => {});', 'fdescribe("b", () => {});'])("is high for a test file that gains %s", async (line) => {
    changed("src/__tests__/b.test.js", `test("b", () => {});\n${line}\n`);
    expect((await riskAfter()).signs).toEqual(expect.arrayContaining([{ kind: "weaker-tests", files: ["src/__tests__/b.test.js"] }]));
  });

  it.each(['test("b", { only: true }, () => {});', 'describe("b", { timeout: 5, "only":true }, () => {});', "  only: true,"])("is high for a test file that gains the option %s", async (line) => {
    changed("src/__tests__/b.test.js", `test("b", () => {});\n${line}\n`);
    expect((await riskAfter()).signs).toEqual(expect.arrayContaining([{ kind: "weaker-tests", files: ["src/__tests__/b.test.js"] }]));
  });

  it.each([
    ["a test that runs alone no more", 'test("b", { only: true }, () => {});', 'test("b", () => {});'],
    ["only: false", 'test("b", () => {});', 'test("b", { only: false }, () => {});'],
    ["an option whose name ends so", 'test("b", () => {});', 'test("b", () => open({ readonly: true, readOnly: true }));'],
  ])("sees no weaker test in %s", async (_name, before, after) => {
    changed("src/__tests__/b.test.js", `${before}\n`);
    commitAll(install.repository, "before");
    git(install.repository, "tag", "-f", "v1");
    changed("src/__tests__/b.test.js", `${after}\n`);
    expect((await riskAfter()).signs.map((sign: { kind: string }) => sign.kind)).not.toContain("weaker-tests");
  });

  it("says that nobody looked for softer checks in a test that checks with node:assert", async () => {
    changed("src/__tests__/b.test.js", 'const assert = require("node:assert");\ntest("b", () => assert.equal(1, 1));\n');
    commitAll(install.repository, "asserting");
    git(install.repository, "tag", "-f", "v1");
    changed("src/__tests__/b.test.js", 'const assert = require("node:assert");\ntest("b", () => assert.ok(true));\n');
    expect((await riskAfter()).notLooked.join(" ")).toContain("src/__tests__/b.test.js");
  });

  it("tells that the project's file changed since the first review, also after the person's answer", async () => {
    put(projectFile(), 'paths: ["src/**"]\n');
    await install.review();
    writeFileSync(keptAnswerFile(install.root, "demo", readdirSync(reviewsFolder(install.root, "demo")).filter((name) => name.endsWith(".json"))[0]), "{}");
    put(projectFile(), "");
    expect((await riskAfter()).projectFile.changed).toContain("1 path taken out");
  });

  it("is high for a changed setting of a linter or a type checker", async () => {
    changed("tsconfig.json", '{ "compilerOptions": { "strict": false } }\n');
    changed(".eslintrc.json", "{}\n");

    expect(await riskAfter()).toMatchObject({ level: "high", signs: [{ kind: "check-settings", files: [".eslintrc.json", "tsconfig.json"] }] });
  });

  it("is high for a test made weaker since the start", async () => {
    rmSync(join(install.repository, "src", "__tests__", "b.test.js"));

    const risk = await riskAfter();

    expect(risk).toMatchObject({ level: "high", signs: [{ kind: "weaker-tests", files: ["src/__tests__/b.test.js"] }] });
  });

  it("says that nobody read the tests of a language it does not read", async () => {
    changed("tests/test_a.py", "def test_a():\n    assert True\n");
    changed("src/lib.rs", "pub fn lib() {}\n");

    const risk = await riskAfter();

    expect(risk.notLooked.join(" ")).toMatch(/weaker tests.*tests\/test_a\.py/);
    expect(risk.notLooked.join(" ")).toMatch(/src\/lib\.rs/);
  });

  it("is high for a commit by someone the repository does not commit as, and names the author without the address", async () => {
    changed("src/theirs.js", "module.exports = 1;\n");
    commitAll(install.repository, "from another");

    const risk = await riskAfter();

    expect(risk).toMatchObject({ level: "high", signs: [{ kind: "unknown-author" }], authors: ["t"] });
    expect(risk.reasons.join(" ")).toContain("t");
    expect(JSON.stringify(risk)).not.toContain("t@t");
  });

  it("takes the repository's own address, and work not committed, for the person's own", async () => {
    git(install.repository, "config", "user.email", "t@t");
    changed("src/mine.js", "module.exports = 1;\n");
    commitAll(install.repository, "mine");
    changed("src/more.js", "module.exports = 2;\n");

    expect(await riskAfter()).toMatchObject({ level: "low", authors: ["t"] });
  });

  it("reads the people and the paths of the project's file, and keeps no address", async () => {
    put(projectFile(), "paths:\n  - src/customers/\n  - '**/*.pii.js'\npeople:\n  - T@t\n");
    changed("src/theirs.js", "module.exports = 1;\n");
    commitAll(install.repository, "from a person of the project");

    expect(await riskAfter()).toMatchObject({ level: "low", projectFile: { paths: 2, people: 1 } });

    changed("src/customers/list.js", "module.exports = [];\n");
    changed("lib/deep/name.pii.js", "module.exports = 1;\n");
    const risk = await riskAfter();

    expect(risk).toMatchObject({ level: "high", signs: [{ kind: "project-path", files: ["lib/deep/name.pii.js", "src/customers/list.js"] }] });
    expect(JSON.stringify(install.records())).not.toMatch(/t@t/i);
  });

  it("tells an entry taken out of the project's file between two rounds", async () => {
    put(projectFile(), "paths:\n  - src/customers/\n  - src/billing/\npeople:\n  - me@example.org\n");
    const first = await riskAfter();
    expect(first.projectFile.changed).toBeUndefined();

    put(projectFile(), "paths:\n  - src/billing/\npeople:\n  - me@example.org\n");
    expect((await riskAfter()).projectFile).toMatchObject({ paths: 1, changed: "review-full-look.yaml changed since the first review of this work: 1 path taken out." });

    rmSync(projectFile());
    expect((await riskAfter()).projectFile).toMatchObject({ fingerprint: null, changed: "review-full-look.yaml changed since the first review of this work: 2 paths and 1 person taken out." });
  });

  it.each([
    ["is not the shape it should be", "paths: src\n"],
    ["is not YAML", "paths: [\n"],
    ["holds a field nobody knows", "path:\n  - src/customers/\n"],
  ])("is high, and says so, when the project's file %s", async (_, content) => {
    put(projectFile(), content);

    const risk = await riskAfter();

    expect(risk.level).toBe("high");
    expect(risk.reasons.join(" ")).toContain("review-full-look.yaml cannot be read");
  });

  it("is high when the project's file may not be opened", async () => {
    put(projectFile(), "paths: []\n");
    chmodSync(projectFile(), 0o000);

    expect((await riskAfter()).level).toBe("high");
  });

  it("stays high on the reviewer's low beside a sign", async () => {
    changed("src/oauth.js", "module.exports = 1;\n");

    const risk = await riskAfter(reviewerRisk("low"));

    expect(risk.level).toBe("high");
    expect(risk.reasons).not.toContain("the reviewer's own sentence");
  });

  it("is high on the reviewer's high alone, and on a yes to a thing it was asked by name", async () => {
    expect(await riskAfter(reviewerRisk("high"))).toMatchObject({ level: "high", reasons: ["The reviewer: the reviewer's own sentence"] });
    expect(await riskAfter(reviewerRisk("low", ["personalData"]))).toMatchObject({ level: "high", reasons: ["The reviewer saw personal data: seen"] });
  });

  it("is rated for work a check stopped", async () => {
    changed("src/oauth.js", "module.exports = 1;\n");
    install.plan({ doneWhen: ["test -f no-such-file"] });

    await install.review();

    expect(install.records()[0]).toMatchObject({ status: "check-failed", risk: { level: "high" } });
  });
});
