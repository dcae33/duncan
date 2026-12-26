import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { historyMove } from "../room/history";

/** A disk that does not keep what it was given is noticed. */

jest.mock("node:fs", () => {
  const actual = jest.requireActual<typeof import("node:fs")>("node:fs");
  return {
    ...actual,
    renameSync: (from: string, to: string): void => {
      actual.renameSync(from, to);
      if (to.endsWith("todos.md")) actual.truncateSync(to, 1);
    },
  };
});

it("says so when the written source does not hold what was written", async () => {
  const root = fs.mkdtempSync(join(tmpdir(), "history-written-"));
  const project = join(root, "workspaces", "home", "projects", "bakery");
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
  fs.writeFileSync(join(project, "todos.md"), "## A\n\nwords\n## B\n");
  await expect(historyMove({ rootDir: root, projectDir: project, project: "bakery", file: "todos.md", take: ["## A"] })).rejects.toThrow("does not hold what was written");
  expect(fs.readFileSync(join(project, "history", ".move.json"), "utf-8")).toContain("## A");
  fs.rmSync(root, { recursive: true, force: true });
});
