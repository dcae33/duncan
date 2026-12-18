import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keepClaimedState } from "../tasks/claimed-state";
import { describeWeaker, weakerSinceClaim } from "../tasks/weaker-tests";

/** A test file of a shop changed after the claim, in each way a test can be made weaker, and in ways that are not. */

const ROOT = mkdtempSync(join(tmpdir(), "weaker-tests-"));
const CODEBASES = join(ROOT, "codebases");
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
let count = 0;
function shopWith(files: Record<string, string>): { name: string; put: (path: string, text: string) => void; take: (path: string) => void; dir: string } {
  const name = `shop-${++count}`;
  const dir = join(CODEBASES, name);
  const put = (path: string, text: string): void => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir, env });
  for (const [path, text] of Object.entries(files)) put(path, text);
  return { name, put, take: (path) => rmSync(join(dir, path)), dir };
}

const PRICE_TEST = [
  'describe("the price", () => {',
  '  it("is one", () => {',
  "    expect(price()).toBe(1);",
  "  });",
  '  it("is quick", () => {',
  "    expect(timeOf(price)).toBeLessThan(50);",
  "  });",
  '  it("has a tax", () => {',
  "    expect(tax()).toEqual({ rate: 2 });",
  "  });",
  "});",
  "",
].join("\n");

async function namedAfter(change: (shop: ReturnType<typeof shopWith>) => void, files: Record<string, string> = { "src/__tests__/price.test.ts": PRICE_TEST }) {
  const shop = shopWith(files);
  const claimed = await keepClaimedState(CODEBASES, shop.name);
  change(shop);
  return weakerSinceClaim(claimed, CODEBASES);
}

describe("tests made weaker since the claim", () => {
  it("names a test taken out, one skipped, an expectation changed and a limit made wider, and not one added", async () => {
    const found = await namedAfter(({ put }) =>
      put(
        "src/__tests__/price.test.ts",
        PRICE_TEST.replace('  it("has a tax", () => {\n    expect(tax()).toEqual({ rate: 2 });\n  });\n', "")
          .replace('it("is one"', 'it.skip("is one"')
          .replace("toBeLessThan(50)", "toBeLessThan(500)")
          .replace("expect(price()).toBe(1);", "expect(price()).toBe(2);\n    expect(price()).toBeGreaterThan(0);") +
          'it("is never negative", () => {\n  expect(price()).not.toBeLessThan(0);\n});\n',
      ),
    );
    expect(found.map(({ what }) => what).sort()).toEqual(["expectation-changed", "expectation-changed", "limit-wider", "test-skipped"].sort());
    const file = found[0].file;
    expect(file).toMatch(/^shop-\d+\/src\/__tests__\/price\.test\.ts$/);
    expect(found.find(({ what }) => what === "limit-wider")?.detail).toBe("toBeLessThan(50) became toBeLessThan(500)");
    expect(found.filter(({ what }) => what === "expectation-changed").map(({ detail }) => detail).sort()).toEqual(["was: expect(price()).toBe(1);", "was: expect(tax()).toEqual({ rate: 2 });"]);
  });

  it("names a test taken out by its title, and a test file taken out", async () => {
    const lessOne = await namedAfter(({ put }) => put("src/__tests__/price.test.ts", PRICE_TEST.replace('  it("is quick", () => {\n    expect(timeOf(price)).toBeLessThan(50);\n  });\n', "")));
    expect(lessOne.map(({ what, detail }) => [what, detail])).toEqual([["test-removed", '1 test(s) fewer, among them: "is quick"'], ["expectation-changed", "was: expect(timeOf(price)).toBeLessThan(50);"]]);
    const gone = await namedAfter(({ take }) => take("src/__tests__/price.test.ts"));
    expect(gone).toEqual([expect.objectContaining({ what: "file-removed" })]);
  });

  it("names nothing for a test moved to another file, a test renamed, an expectation laid out anew, or a test added", async () => {
    const renamed = PRICE_TEST.replace('it("is one"', 'it("costs one"').replace("expect(tax()).toEqual({ rate: 2 });", "expect(tax()).toEqual({\n      rate: 2,\n    });");
    expect(
      await namedAfter(({ put, take }) => {
        take("src/__tests__/price.test.ts");
        put("src/__tests__/cost.test.ts", `${renamed}it("rounds", () => {\n  expect(round(1.5)).toBe(2);\n});\n`);
      }),
    ).toEqual([]);
    expect(await namedAfter(({ put }) => put("src/price.ts", "export const price = () => 2;\n"))).toEqual([]);
  });

  it("names nothing where nothing was kept at the claim, and asks for the reasons in the task's notes", async () => {
    expect(await weakerSinceClaim(undefined, CODEBASES)).toEqual([]);
    expect(await weakerSinceClaim({ at: "", once: "no codebase" }, CODEBASES)).toEqual([]);
    expect(describeWeaker([{ file: "shop/a.test.ts", what: "test-skipped", detail: "1 test(s) or block(s) newly skipped" }])).toBe(
      "Tests made weaker since the claim: shop/a.test.ts: 1 test(s) or block(s) newly skipped. Write the reason for each in the task's notes.",
    );
  });
});
