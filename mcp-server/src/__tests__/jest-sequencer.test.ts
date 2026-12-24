import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** The order of the tests and their parts: whatever the split, every file runs once, and the slow ones are spread. */

interface TestFile {
  path: string;
}
interface Sequencer {
  shard: (tests: TestFile[], options: { shardIndex: number; shardCount: number }) => TestFile[];
  sort: (tests: unknown[]) => TestFile[];
}
const EvenSequencer = jest.requireActual<(new () => Sequencer) & { SLOW: Record<string, number> }>("../../jest.sequencer.cjs");

const files = readdirSync(__dirname).filter((name) => name.endsWith(".test.ts")).map((name) => ({ path: join(__dirname, name) }));
const isSlow = (test: TestFile): boolean => Object.keys(EvenSequencer.SLOW).some((name) => test.path.endsWith(`/${name}.test.ts`));

describe("the split of a whole run", () => {
  it.each([1, 2, 3, 4, 7, files.length + 3])("gives every file to exactly one of %i parts, whatever order they come in", (shardCount) => {
    const parts = Array.from({ length: shardCount }, (_unused, at) => new EvenSequencer().shard(at % 2 === 0 ? files : [...files].reverse(), { shardIndex: at + 1, shardCount }));
    expect(parts.flat().map((test) => test.path).sort()).toEqual(files.map((test) => test.path).sort());
  });

  it("spreads the slow files", () => {
    const counts = [1, 2, 3, 4].map((shardIndex) => new EvenSequencer().shard(files, { shardIndex, shardCount: 4 }).filter(isSlow).length);
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(6);
    expect(Math.min(...counts)).toBeGreaterThan(0);
  });

  it("lists only files that are there", () => {
    expect(Object.keys(EvenSequencer.SLOW).filter((name) => !existsSync(join(__dirname, `${name}.test.ts`)))).toEqual([]);
  });
});
