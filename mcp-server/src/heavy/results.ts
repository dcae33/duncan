/**
 * Read what a Jest or Vitest run found from its console output: the test counts from the summary
 * line and the names of the failing tests. Used to combine shards and by the night's morning report.
 */

export interface TestCounts {
  passed: number;
  failed: number;
  total: number;
}

export interface TestResults {
  counts: TestCounts | null;
  failingTests: string[];
}

const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, "");
}

function count(line: string, label: string): number {
  const match = new RegExp(`(\\d+) ${label}`).exec(line);
  return match === null ? 0 : Number(match[1]);
}

/** The last test summary line: Jest's "Tests: 1 failed, 9 passed, 10 total" or Vitest's "Tests 1 failed | 9 passed (10)". */
function parseCounts(lines: string[]): TestCounts | null {
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index];
    const jest = /^\s*Tests:\s+(.*\d+ total.*)$/.exec(line);
    if (jest !== null) {
      return { passed: count(jest[1], "passed"), failed: count(jest[1], "failed"), total: count(jest[1], "total") };
    }
    const vitest = /^\s*Tests\s+(.*)\((\d+)\)\s*$/.exec(line);
    if (vitest !== null) {
      return { passed: count(vitest[1], "passed"), failed: count(vitest[1], "failed"), total: Number(vitest[2]) };
    }
  }
  return null;
}

/**
 * Jest names a failing test on a "●" line, after the FAIL line of its file; a file that did not run
 * names itself "Test suite failed to run", so the file is put in front. Vitest names it on a FAIL line
 * as "file > suite > test". Jest repeats every failure in its closing summary, hence the de-duplication.
 */
function parseFailingTests(lines: string[]): string[] {
  const names: string[] = [];
  let file: string | null = null;
  for (const line of lines) {
    const failLine = /^\s*FAIL\s+(\S.*?)\s*$/.exec(line);
    if (failLine !== null) {
      if (failLine[1].includes(" > ")) names.push(failLine[1]);
      else file = failLine[1].replace(/\s+\(.*\)$/, "");
      continue;
    }
    const bullet = /^\s*● (.+?)\s*$/.exec(line);
    if (bullet !== null) {
      const name = bullet[1];
      if (name.startsWith("Console")) continue;
      names.push(name === "Test suite failed to run" && file !== null ? `${file}: ${name}` : name);
    }
  }
  return [...new Set(names)];
}

/** heavy-run's closing summary, which totals every shard: "  tests: 9 passed, 1 failed, 10 total" and "  failing: name". */
function parseHeavyRunSummary(lines: string[]): TestResults | null {
  let start = -1;
  lines.forEach((line, index) => {
    if (line.startsWith("heavy-run summary:")) start = index;
  });
  if (start === -1) return null;
  let counts: TestCounts | null = null;
  const failingTests: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const totals = /^\s+tests: (\d+) passed, (\d+) failed, (\d+) total$/.exec(line);
    if (totals !== null) counts = { passed: Number(totals[1]), failed: Number(totals[2]), total: Number(totals[3]) };
    const failing = /^\s+failing: (.+)$/.exec(line);
    if (failing !== null) failingTests.push(failing[1]);
  }
  return counts === null ? null : { counts, failingTests };
}

/** What a test run found; heavy-run's own summary, when the output has one, over the last shard's lines. */
export function parseTestOutput(output: string): TestResults {
  const lines = stripAnsi(output).split(/\r?\n/);
  return parseHeavyRunSummary(lines) ?? { counts: parseCounts(lines), failingTests: parseFailingTests(lines) };
}

export function addCounts(results: (TestCounts | null)[]): TestCounts | null {
  const known = results.filter((result): result is TestCounts => result !== null);
  if (known.length === 0) return null;
  return known.reduce((sum, result) => ({
    passed: sum.passed + result.passed,
    failed: sum.failed + result.failed,
    total: sum.total + result.total,
  }));
}
