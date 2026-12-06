import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertBuildFresh } from "./helpers/built-command";

/** The check that tests starting the built command go through, on a temporary source and built file. */

let base: string;
let source: string;
let built: string;

const at = (seconds: number) => new Date(1_700_000_000_000 + seconds * 1000);

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "built-command-fresh-"));
  source = join(base, "src");
  built = join(base, "dist", "cli.js");
  await mkdir(join(source, "deep"), { recursive: true });
  await mkdir(join(source, "__tests__"), { recursive: true });
  await mkdir(join(base, "dist"), { recursive: true });
  await writeFile(join(source, "deep", "module.ts"), "export {};\n", "utf-8");
  await writeFile(join(source, "__tests__", "module.test.ts"), "export {};\n", "utf-8");
  await writeFile(built, "built\n", "utf-8");
});
afterEach(() => rm(base, { recursive: true, force: true }));

describe("assertBuildFresh", () => {
  it("accepts a build made after every source file", async () => {
    await utimes(join(source, "deep", "module.ts"), at(0), at(0));
    await utimes(built, at(10), at(10));
    expect(() => assertBuildFresh(source, built)).not.toThrow();
  });

  it("names the stale build and the build command when a source file is newer", async () => {
    await utimes(built, at(0), at(0));
    await utimes(join(source, "deep", "module.ts"), at(10), at(10));
    expect(() => assertBuildFresh(source, built)).toThrow(/^The build is stale: .*npm run build/);
  });

  it("names the missing build and the build command", async () => {
    await rm(built);
    expect(() => assertBuildFresh(source, built)).toThrow(/^The build is missing: .*npm run build/);
  });

  it("does not count a test file as a source of the build", async () => {
    await utimes(built, at(0), at(0));
    await utimes(join(source, "deep", "module.ts"), at(-10), at(-10));
    await utimes(join(source, "__tests__", "module.test.ts"), at(10), at(10));
    expect(() => assertBuildFresh(source, built)).not.toThrow();
  });
});
