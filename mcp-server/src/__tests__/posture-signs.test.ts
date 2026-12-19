jest.mock("../config.js", () => ({ config: { rootDir: "/nonexistent", domain: "it", projectsDir: "/nonexistent/projects", codebasesDir: "/nonexistent/codebases" } }));

import { renderPlan, type ContractsData, type TaskData } from "../templates/plan";
import { postureSigns } from "../validation/plan-review";

/** What a plan touches, read from its Contracts section and the file paths of its tasks, never from its words. */

const task = (overrides: Partial<TaskData> = {}): TaskData => ({
  task: "P1.1",
  name: "Count the parcels",
  files: ["src/parcels/count.ts"],
  owner: "backend",
  parallel: false,
  blockedBy: [],
  implements: ["FR-001"],
  action: "Count each parcel once.",
  verify: "npm test",
  done: "Each parcel is counted once.",
  ...overrides,
});

const planWith = (tasks: TaskData[], overrides: { overview?: string; contracts?: ContractsData } = {}): string =>
  renderPlan({
    name: "parcels",
    overview: overrides.overview ?? "Count the parcels.",
    specRef: "specs/parcels.md",
    dependencies: [],
    ...(overrides.contracts === undefined ? {} : { contracts: overrides.contracts }),
    phases: [{ name: "Build", number: 1, tasks }],
  });

const signsOfFile = (file: string) => postureSigns(planWith([task({ files: [file] })]));

describe("the signs of a plan", () => {
  it("gives one sign of kind contracts for a Contracts section", () => {
    const content = planWith([task()], { contracts: { structures: [{ name: "Parcel", description: "One parcel." }], interfaces: [{ name: "count", description: "Counts parcels." }] } });
    expect(postureSigns(content)).toEqual([{ kind: "contracts" }]);
  });

  it("gives a data-shape sign, with its task and file, for a file in a folder of migrations", () => {
    expect(signsOfFile("src/db/migrations/004-add-column.ts")).toEqual([{ kind: "data-shape", task: "P1.1", file: "src/db/migrations/004-add-column.ts" }]);
  });

  it("gives a data-shape sign for a file of schemas", () => {
    expect(signsOfFile("src/validation/schemas.ts")).toEqual([{ kind: "data-shape", task: "P1.1", file: "src/validation/schemas.ts" }]);
  });

  it("gives a boundary sign for an example environment file", () => {
    expect(signsOfFile(".env.example")).toEqual([{ kind: "boundary", task: "P1.1", file: ".env.example" }]);
  });

  it("gives a boundary sign for a file in a folder of auth", () => {
    expect(signsOfFile("src/auth/session.ts")).toEqual([{ kind: "boundary", task: "P1.1", file: "src/auth/session.ts" }]);
  });

  it("gives a boundary sign for a workflow of the repository's checks", () => {
    expect(signsOfFile(".github/workflows/release.yml")).toEqual([{ kind: "boundary", task: "P1.1", file: ".github/workflows/release.yml" }]);
  });

  it("gives none for a document or a test, whatever their names say", () => {
    expect(signsOfFile("docs/guides/secrets-and-checks.md")).toEqual([]);
    expect(signsOfFile("src/__tests__/schema.test.ts")).toEqual([]);
  });

  it("gives no path sign for a task that declares driver, and one for a second task with the same file and no posture", () => {
    const migration = "src/db/migrations/005-drop-column.ts";
    const content = planWith([task({ files: [migration], posture: "driver" }), task({ task: "P1.2", name: "Drop the column", files: [migration] })]);
    expect(postureSigns(content)).toEqual([{ kind: "data-shape", task: "P1.2", file: migration }]);
  });

  it("gives none for a plan whose words say contract and schema and whose files are plain code", () => {
    const content = planWith([task({ action: "Keep the contract and the schema of a parcel as they are, and the migration too." })], { overview: "The contract, the schema and the migration of parcels stay as they are." });
    expect(postureSigns(content)).toEqual([]);
  });

  it("gives none for a plan whose tasks name no file", () => {
    expect(postureSigns(planWith([task({ files: [] })]))).toEqual([]);
  });

  it("reads a name by its last part without its last ending, case ignored, and never a test or a document inside a folder that is a sign", () => {
    expect(signsOfFile("src/auth.config.ts")).toEqual([]);
    expect(signsOfFile("src/types/schema.d.ts")).toEqual([]);
    expect(signsOfFile("src/Auth/Session.ts")).toEqual([{ kind: "boundary", task: "P1.1", file: "src/Auth/Session.ts" }]);
    expect(signsOfFile("src/auth/README.md")).toEqual([]);
  });
});
