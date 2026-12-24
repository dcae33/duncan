import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readRecords } from "../benchmark/records";
import { follow, install, placesOfInstall, planAndRun, setUpComparison, shownCommands } from "./helpers/comparison-route-fixture";
import { itInSandbox } from "./helpers/sandbox-fixture";

/** The same way as the readme's comparison, with both sides run in the sandbox. */

setUpComparison("comparison-sandbox");

describe("the readme's way to a comparison", () => {
  itInSandbox("runs both sides in the sandbox, where the side's own Duncan works", async () => {
    for (const command of shownCommands.filter((shown) => shown.includes("benchmark-task-check"))) follow(command, install.root);
    const planId = await planAndRun(false);
    const records = (await readRecords(placesOfInstall())).filter((record) => record.roundId === planId);
    expect(records.map((record) => record.sandbox)).toEqual(records.map(() => "sandboxed"));
    const asked = records.filter((record) => record.configuration === "with-duncan").map((record) => readFileSync(join(record.runDir, "duncan-said.json"), "utf-8"));
    expect(asked).toHaveLength(9);
    for (const answer of asked) expect(JSON.parse(answer).workspaces).toMatchObject([{ name: "main" }]);
  }, 240_000);
});
