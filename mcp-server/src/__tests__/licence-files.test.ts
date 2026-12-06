import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { classifyPath, loadManifest } from "../product/manifest";

const repoRoot = join(__dirname, "..", "..", "..");
const read = (...segments: string[]): string => readFileSync(join(repoRoot, ...segments), "utf-8");

const APACHE_2_SHA256 = "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30";

describe("the licence file", () => {
  // A checkout whose git converts line endings still holds the published text.
  const licence = read("LICENSE").replace(/\r\n/g, "\n");

  it("is the published Apache License 2.0, byte for byte", () => {
    expect(createHash("sha256").update(licence).digest("hex")).toBe(APACHE_2_SHA256);
  });

  it("holds no line that reserves rights", () => {
    expect(licence.split("\n").filter((line) => /rights reserved|grants no licen[cs]e/i.test(line))).toEqual([]);
  });
});

describe("the notice file", () => {
  const lines = read("NOTICE").replace(/\r\n/g, "\n").split("\n");

  it("has the product's name on line 1 and a copyright line on line 2", () => {
    expect(lines[0]).toBe("Duncan");
    expect(lines[1]).toMatch(/^Copyright \d{4} \S.*$/);
  });

  it("names the Apache License, Version 2.0, and the file LICENSE", () => {
    const text = lines.join("\n");
    expect(text).toContain("Apache License, Version 2.0");
    expect(text).toContain("LICENSE");
  });

  it("holds no address", () => {
    expect(lines.join("\n")).not.toMatch(/https?:|www\.|@/);
  });
});

describe("the shipped manifest", () => {
  it("puts the licence file and the notice file in the engine class", async () => {
    const manifest = await loadManifest(repoRoot);
    for (const file of ["LICENSE", "NOTICE"]) expect(classifyPath(manifest, file).class).toBe("engine");
  });
});

describe("the package", () => {
  const PROFILE = "https://github.com/dcae33";
  const REPOSITORY = "https://github.com/dcae33/duncan";
  const authorName = read("NOTICE").split("\n")[1].replace(/^Copyright \d{4} /, "");
  const packageFile = JSON.parse(read("mcp-server", "package.json"));
  const lockFile = JSON.parse(read("mcp-server", "package-lock.json"));

  it("reads Apache-2.0 in the package file and in the root package of the lock file", () => {
    expect(packageFile.license).toBe("Apache-2.0");
    expect(lockFile.packages[""].license).toBe("Apache-2.0");
  });

  it("names the author as the notice file does, with the profile", () => {
    expect(authorName.length).toBeGreaterThan(0);
    expect(packageFile.author).toEqual({ name: authorName, url: PROFILE });
  });

  it("names the repository, its folder, the home page and the issue tracker", () => {
    expect(packageFile.repository).toEqual({ type: "git", url: `git+${REPOSITORY}.git`, directory: "mcp-server" });
    expect(packageFile.homepage).toBe(`${REPOSITORY}#readme`);
    expect(packageFile.bugs).toEqual({ url: `${REPOSITORY}/issues` });
  });
});
