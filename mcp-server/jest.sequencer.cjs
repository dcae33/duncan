const { basename } = require("node:path");
const { default: Sequencer } = require("@jest/test-sequencer");

/**
 * The order of the test files, and which part of a split run each belongs to. Jest deals files to the
 * parts by a hash of their names, so slow files met in one part and the machine waited for the last of
 * them. Here each file goes to the part with the least to do, the slow ones first, and starts in that
 * order. Every file still runs once, which jest-sequencer.test.ts holds.
 */

/** Files that took more than 8 seconds in a whole run, in seconds, measured 2026-12-24. A figure out of date costs balance and nothing else. */
const SLOW = {
  "benchmark-comparison-sandbox": 49,
  "whole-record-doubts": 48,
  "benchmark-comparison-route": 41,
  "instance-migration-apply": 39,
  "engine-without-parts": 36,
  "instance-migration-check": 34,
  "whole-record-doors": 32,
  "close-once": 30,
  "milestone-suite": 29,
  "knowledge-propose": 28,
  "tests-for-run": 28,
  "rules-keep": 27,
  "close-no-change": 27,
  "sandbox-hooks": 23,
  "sandbox-heavy": 22,
  "rules-keep-rules": 22,
  "close-checks": 20,
  "tests-for-pick": 20,
  "rules-propose": 20,
  "send-back-hook": 19,
  "release-walk": 19,
  "rules-reach-codebases": 19,
  "tests-for-version-only": 18,
  "load-memory-hook": 18,
  "instance-migration": 17,
  "layers-install": 16,
  "review-change-cli": 16,
  "rules-reach-hooks": 14,
  "tool-packages-command": 14,
  "night-report": 14,
  "upgrade-install-route": 13,
  "heavy-run-cli": 11,
  "notes-version-free": 11,
  "browser-capability-command": 11,
  "graph-hook": 10,
  "tests-for-command": 10,
  "night-runner": 10,
  "eval-cli-surface": 9,
  "benchmark-run-cli": 9,
  "instance-migration-placements": 9,
  "install-from-repository": 9,
  "host-approve-tool": 9,
  "release-archive": 9,
  "graph-knowledge-hook": 8,
  "worktree-package": 8,
  "night-sign-ins": 8,
};

/** What an unlisted file is taken to cost. */
const USUAL = 1.5;

const nameOf = (test) => basename(test.path).replace(/\.test\.ts$/, "");
const costOf = (test) => SLOW[nameOf(test)] ?? USUAL;
const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

class EvenSequencer extends Sequencer {
  shard(tests, { shardIndex, shardCount }) {
    const parts = Array.from({ length: shardCount }, () => ({ cost: 0, tests: [] }));
    // Sorted by path within one cost, so that each part comes to the same answer by itself.
    for (const test of [...tests].sort((a, b) => costOf(b) - costOf(a) || byPath(a, b))) {
      const part = parts.reduce((least, candidate) => (candidate.cost < least.cost ? candidate : least));
      part.cost += costOf(test);
      part.tests.push(test);
    }
    return parts[shardIndex - 1].tests;
  }

  sort(tests) {
    const usual = super.sort(tests.filter((test) => SLOW[nameOf(test)] === undefined));
    return [...tests.filter((test) => SLOW[nameOf(test)] !== undefined).sort((a, b) => costOf(b) - costOf(a) || byPath(a, b)), ...usual];
  }
}

module.exports = EvenSequencer;
module.exports.SLOW = SLOW;
