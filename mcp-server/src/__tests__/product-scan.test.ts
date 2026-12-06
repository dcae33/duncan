import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildRules, loadDenyList, parseDenyList, ScanError, scanText, scanTree, summarize } from "../product/scan";

// Secret-shaped strings are assembled here so this file itself holds none.
const fakeKeyBlock = ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" ");
const fakeGithubToken = "ghp_" + "a1B2c3D4e5F6g7H8i9J0".repeat(2);
const fakeSkToken = "sk-" + "Zy9Xw8Vu7Ts6Rq5Po4Nm3Lk2Ji1".repeat(2);
const fakePassword = "hunter" + "2" + "Horse";

const DENY = `
version: 1
patterns:
  - name: operator-name
    pattern: "Jane Roe"
  - name: operator-handle
    pattern: "jroe"
    wholeWord: true
  - name: org-acronym
    pattern: "ACME"
    caseSensitive: true
    wholeWord: true
  - name: employer-host
    pattern: "acme-corp.example"
  - name: home-path
    pattern: "/home/jroe"
`;

const rules = buildRules(parseDenyList(DENY));

function patternsOf(text: string, file = "a.md"): string[] {
  return scanText(file, text, rules).map((finding) => finding.pattern);
}

describe("parseDenyList", () => {
  it("reads named patterns with defaults: case-insensitive, substring", () => {
    const list = parseDenyList(DENY);
    expect(list.patterns[0]).toEqual({ name: "operator-name", pattern: "Jane Roe", caseSensitive: false, wholeWord: false });
    expect(list.patterns[2]).toMatchObject({ caseSensitive: true, wholeWord: true });
  });

  it("refuses a duplicate name, an unknown field, a bad name and an empty pattern", () => {
    expect(() => parseDenyList("version: 1\npatterns:\n  - {name: a, pattern: x}\n  - {name: a, pattern: y}\n")).toThrow(/"a" is used twice/);
    expect(() => parseDenyList("version: 1\npatterns:\n  - {name: a, pattern: x, regex: true}\n")).toThrow(/Unrecognized key.*regex/);
    expect(() => parseDenyList("version: 1\npatterns:\n  - {name: Not Kebab, pattern: x}\n")).toThrow(/lowercase/);
    expect(() => parseDenyList("version: 1\npatterns:\n  - {name: a, pattern: ''}\n")).toThrow(/patterns\.0\.pattern/);
  });

  it("reads allowIn as a list of files and a deny-list without it as before", () => {
    const list = parseDenyList("version: 1\npatterns:\n  - {name: a, pattern: x, allowIn: [README.md, docs/a.md]}\n  - {name: b, pattern: y}\n");
    expect(list.patterns[0].allowIn).toEqual(["README.md", "docs/a.md"]);
    expect(list.patterns[1]).toEqual({ name: "b", pattern: "y", caseSensitive: false, wholeWord: false });
  });

  it("refuses an empty path and an empty list in allowIn", () => {
    expect(() => parseDenyList("version: 1\npatterns:\n  - {name: a, pattern: x, allowIn: ['']}\n")).toThrow(/patterns\.0\.allowIn\.0/);
    expect(() => parseDenyList("version: 1\npatterns:\n  - {name: a, pattern: x, allowIn: []}\n")).toThrow(/patterns\.0\.allowIn/);
  });

  it("still refuses an unknown field next to allowIn", () => {
    expect(() => parseDenyList("version: 1\npatterns:\n  - {name: a, pattern: x, allowIn: [a.md], allowedIn: [a.md]}\n")).toThrow(/Unrecognized key.*allowedIn/);
  });
});

describe("loadDenyList", () => {
  it("refuses a missing deny-list rather than scanning for nothing", async () => {
    await expect(loadDenyList(join(tmpdir(), "no-such-instance-root"))).rejects.toThrow(ScanError);
  });
});

describe("scanText: deny-list patterns", () => {
  it("finds a name however it is capitalised, with file, line and pattern name", () => {
    const findings = scanText("docs/a.md", "first line\nwritten by JANE roe today\n", rules);
    expect(findings).toEqual([{ file: "docs/a.md", line: 2, column: 12, pattern: "operator-name", kind: "deny-list" }]);
  });

  it("honours the word-boundary option", () => {
    expect(patternsOf("user jroe wrote this")).toEqual(["operator-handle"]);
    expect(patternsOf("jroe-api and (jroe)")).toEqual(["operator-handle"]);
    expect(patternsOf("jroesque, ajroe, jroe2")).toEqual([]);
  });

  it("honours the case-sensitivity option", () => {
    expect(patternsOf("the ACME team")).toEqual(["org-acronym"]);
    expect(patternsOf("an acme sprocket, Acme too")).toEqual([]);
  });

  it("finds hostnames and home paths as substrings", () => {
    expect(patternsOf("see https://git.acme-corp.example/repo")).toEqual(["employer-host"]);
    expect(patternsOf("cd /home/jroe/proj")).toEqual(["operator-handle", "home-path"]);
  });

  it("reports a pattern once per line and once per matching line", () => {
    expect(patternsOf("Jane Roe and jane roe\nJane Roe")).toEqual(["operator-name", "operator-name"]);
  });

  it("finds an identifier in the file's path, at line 0", () => {
    const findings = scanText("notes/jane roe-notes.md", "clean\n", rules);
    expect(findings).toEqual([{ file: "notes/jane roe-notes.md", line: 0, column: 0, pattern: "operator-name", kind: "deny-list" }]);
  });

  it("finds nothing in clean text", () => {
    expect(patternsOf("A sample app with a demo-api and a README.\n")).toEqual([]);
  });
});

describe("scanText: built-in secret checks", () => {
  it("finds a private key block", () => {
    expect(patternsOf(`key:\n${fakeKeyBlock}\nMIIE...`)).toEqual(["secret-private-key"]);
  });

  it.each([
    ["a GitHub token", `token ${fakeGithubToken}`],
    ["an API key with an sk- prefix", `KEY=${fakeSkToken}`],
    ["an AWS access key id", `id ${"AKIA" + "ABCDEFGHIJKLMNOP"}`],
  ])("finds %s", (_label, text) => {
    expect(patternsOf(text)).toEqual(["secret-token"]);
  });

  it("finds a password assignment with a literal value, quoted or not", () => {
    expect(patternsOf(`password: "${fakePassword}"`)).toEqual(["secret-password-assignment"]);
    expect(patternsOf(`const pwd = '${fakePassword}';`)).toEqual(["secret-password-assignment"]);
    expect(patternsOf(`DB_PASSWORD=${fakePassword}`)).toEqual(["secret-password-assignment"]);
  });

  it("does not report a field name, a placeholder or a reference", () => {
    expect(patternsOf("password: string;")).toEqual([]);
    expect(patternsOf('password: "<your password>"')).toEqual([]);
    expect(patternsOf('password = "changeme"')).toEqual([]);
    expect(patternsOf("password: ${DB_PASSWORD}")).toEqual([]);
    expect(patternsOf("password = process.env.DB_PASSWORD")).toEqual([]);
    expect(patternsOf("Enter your password to continue")).toEqual([]);
  });

  it("never puts the matched text into a finding", () => {
    const text = `${fakeKeyBlock}\n${fakeGithubToken}\npassword = "${fakePassword}"\nJane Roe`;
    const serialized = JSON.stringify(scanText("a.md", text, rules));
    expect(serialized).not.toContain(fakeGithubToken);
    expect(serialized).not.toContain(fakePassword);
    expect(serialized).not.toContain("PRIVATE");
    expect(serialized).not.toContain("Jane");
    expect(serialized).toContain("secret-private-key");
  });
});

describe("scanTree", () => {
  let root: string;

  async function put(path: string, content: string | Buffer): Promise<void> {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "scan-tree-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const denyList = parseDenyList(DENY);

  it("passes a clean tree and says so in one line", async () => {
    await put("README.md", "A sample app.\n");
    await put("src/a.ts", "export const demo = 1;\n");
    const report = await scanTree({ root, denyList });
    expect(report).toMatchObject({ ok: true, filesScanned: 2, findings: [], byPattern: {} });
    expect(report.summary).toBe("scan-personal: 2 files scanned, 0 findings");
  });

  it("lets the root LICENSE name its owner, but still checks it for secrets", async () => {
    await put("LICENSE", "Copyright (c) 2026 Jane Roe.\n");
    expect(await scanTree({ root, denyList })).toMatchObject({ ok: true, filesScanned: 1 });
    await put("LICENSE", `Copyright (c) 2026 Jane Roe.\n${fakeKeyBlock}\n`);
    const report = await scanTree({ root, denyList });
    expect(report.findings.map((finding) => finding.pattern)).toEqual(["secret-private-key"]);
  });

  it("applies the deny-list to a LICENSE file anywhere but the root", async () => {
    await put("vendor/LICENSE", "Copyright (c) 2026 Jane Roe.\n");
    const report = await scanTree({ root, denyList });
    expect(report.findings.map((finding) => finding.pattern)).toEqual(["operator-name"]);
  });

  it("lets the root NOTICE name its owner, but still checks it for secrets", async () => {
    await put("NOTICE", "Sample\nCopyright 2026 Jane Roe\n");
    expect(await scanTree({ root, denyList })).toMatchObject({ ok: true, filesScanned: 1 });
    await put("NOTICE", `Copyright 2026 Jane Roe\n${fakeKeyBlock}\n`);
    const report = await scanTree({ root, denyList });
    expect(report.findings.map((finding) => finding.pattern)).toEqual(["secret-private-key"]);
  });

  it("applies the deny-list to a NOTICE file anywhere but the root", async () => {
    await put("vendor/NOTICE", "Copyright 2026 Jane Roe\n");
    const report = await scanTree({ root, denyList });
    expect(report.findings.map((finding) => finding.pattern)).toEqual(["operator-name"]);
  });

  describe("a pattern allowed in named files", () => {
    const allowingName = parseDenyList(`
version: 1
patterns:
  - name: operator-name
    pattern: "Jane Roe"
    allowIn: [README.md]
  - name: org-acronym
    pattern: "ACME"
    caseSensitive: true
`);

    it("gives no finding for the pattern in the named file and a finding in any other file", async () => {
      await put("README.md", "By Jane Roe.\n");
      await put("NOTES.md", "By Jane Roe.\n");
      const report = await scanTree({ root, denyList: allowingName });
      expect(report.findings).toEqual([{ file: "NOTES.md", line: 1, column: 4, pattern: "operator-name", kind: "deny-list" }]);
    });

    it("still reports a second pattern and a secret in the named file", async () => {
      await put("README.md", `By Jane Roe at ACME.\n${fakeKeyBlock}\n`);
      const report = await scanTree({ root, denyList: allowingName });
      expect(report.findings.map((finding) => finding.pattern)).toEqual(["org-acronym", "secret-private-key"]);
    });

    it("never lets a secret check off, even for a pattern that carries the check's name", async () => {
      await put("README.md", `${fakeKeyBlock}\n`);
      const report = await scanTree({ root, denyList: parseDenyList("version: 1\npatterns:\n  - {name: secret-private-key, pattern: Jane Roe, allowIn: [README.md]}\n") });
      expect(report.findings.map((finding) => finding.kind)).toEqual(["secret"]);
    });

    it("matches a path whole, so a file of the same name in another folder is not let off", async () => {
      await put("docs/guide.md", "By Jane Roe.\n");
      await put("other/docs/guide.md", "By Jane Roe.\n");
      const report = await scanTree({ root, denyList: parseDenyList("version: 1\npatterns:\n  - {name: operator-name, pattern: Jane Roe, allowIn: [docs/guide.md]}\n") });
      expect(report.findings.map((finding) => finding.file)).toEqual(["other/docs/guide.md"]);
    });

    it("still finds the pattern in the path of the named file", async () => {
      await put("jane roe.md", "clean\n");
      const report = await scanTree({ root, denyList: parseDenyList("version: 1\npatterns:\n  - {name: operator-name, pattern: Jane Roe, allowIn: [jane roe.md]}\n") });
      expect(report.findings).toEqual([{ file: "jane roe.md", line: 0, column: 0, pattern: "operator-name", kind: "deny-list" }]);
    });

    it("applies every pattern everywhere when no pattern has the field", async () => {
      await put("README.md", "By Jane Roe.\n");
      expect((await scanTree({ root, denyList })).findings.map((finding) => finding.pattern)).toEqual(["operator-name"]);
    });

    it("lets scanText callers that name no allowed pattern keep the old behaviour", () => {
      expect(scanText("README.md", "By Jane Roe.\n", buildRules(allowingName)).map((finding) => finding.pattern)).toEqual(["operator-name"]);
    });
  });

  it("reports one finding per pattern class with file and line, and fails", async () => {
    await put("docs/name.md", "line one\nby Jane Roe\n");
    await put("src/host.ts", "const url = 'https://acme-corp.example/x';\n");
    await put("src/path.ts", "// /home/jroe/work\n");
    await put("src/key.pem", `${fakeKeyBlock}\n`);
    const report = await scanTree({ root, denyList });
    expect(report.ok).toBe(false);
    expect(report.findings.map((finding) => `${finding.file}:${finding.line} ${finding.pattern}`).sort()).toEqual([
      "docs/name.md:2 operator-name",
      "src/host.ts:1 employer-host",
      "src/key.pem:1 secret-private-key",
      "src/path.ts:1 home-path",
      "src/path.ts:1 operator-handle",
    ]);
    expect(report.byPattern).toEqual({ "operator-name": 1, "employer-host": 1, "secret-private-key": 1, "home-path": 1, "operator-handle": 1 });
    expect(report.summary).toBe("scan-personal: 4 files scanned, 5 findings in 4 files across 5 patterns");
  });

  it("hides secret values in the whole report", async () => {
    await put("env.txt", `TOKEN=${fakeGithubToken}\npassword = "${fakePassword}"\n`);
    const report = await scanTree({ root, denyList });
    expect(report.findings).toHaveLength(2);
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(fakeGithubToken);
    expect(serialized).not.toContain(fakePassword);
  });

  it("skips .git, node_modules, dist and binary files, but still checks a binary file's name", async () => {
    await put(".git/config", "Jane Roe\n");
    await put("node_modules/pkg/index.js", "Jane Roe\n");
    await put("dist/cli.js", "Jane Roe\n");
    await put("image.png", Buffer.from([0x89, 0x50, 0x00, 0x01, ...Buffer.from("Jane Roe")]));
    await put("jane roe.png", Buffer.from([0x89, 0x50, 0x00, 0x01]));
    const report = await scanTree({ root, denyList });
    expect(report.skipped.binary).toBe(2);
    expect(report.filesScanned).toBe(0);
    expect(report.findings).toEqual([{ file: "jane roe.png", line: 0, column: 0, pattern: "operator-name", kind: "deny-list" }]);
  });

  it("scans exactly the files it is given", async () => {
    await put("a.md", "Jane Roe\n");
    await put("b.md", "Jane Roe\n");
    const report = await scanTree({ root, denyList, files: ["b.md"] });
    expect(report.findings.map((finding) => finding.file)).toEqual(["b.md"]);
  });

  it("treats a deny-list file inside the scanned tree as a finding without reading it", async () => {
    await put(".ai/deny-list.yaml", DENY);
    const report = await scanTree({ root, denyList });
    expect(report.findings).toEqual([{ file: ".ai/deny-list.yaml", line: 0, column: 0, pattern: "deny-list-file", kind: "deny-list" }]);
  });

  it("refuses a root that does not exist", async () => {
    await expect(scanTree({ root: join(root, "missing"), denyList })).rejects.toThrow(/Scan root not found/);
  });
});

describe("summarize", () => {
  it("states files, findings and patterns", () => {
    expect(summarize(3, [])).toBe("scan-personal: 3 files scanned, 0 findings");
  });
});
