import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TELEMETRY_DB_PATH } from "../self-improving/telemetry";
import { PROJECT, makeSharedFixture, put, type SharedFixture } from "./helpers/shared-fixture";

/** validate records each finding; many dead links on one line must not cost one write each. */

jest.setTimeout(60_000);
jest.mock("../config.js", () => ({ config: {} }));

const LINKS = 60;
let shop: SharedFixture;

beforeEach(async () => (shop = await makeSharedFixture("knowledge-shared-writes-")), 60_000);
afterEach(() => shop.cleanup());

/** SQLite's own count of the writes to a database file, at byte 24 of its head. */
const writes = (file: string): number => readFileSync(file).readUInt32BE(24);

it("names each dead link of one line and records them all in one write", () => {
  const links = Array.from({ length: LINKS }, (_, at) => `[${at}](gone-${at}.md)`).join(" ");
  put(join(shop.repository, "docs", "project", "knowledge", "INDEX.md"), `# shop-api\n\n## Topics\n\n${links}\n`);
  const database = join(shop.install.root, TELEMETRY_DB_PATH);
  const validate = () => shop.run("validate", { project: PROJECT });
  const first = validate();
  expect(first.status).toBe(0);
  const before = writes(database);

  const { answer } = validate();

  expect(answer.violations.filter(({ rule }: { rule: string }) => rule === "knowledge-record-missing")).toHaveLength(LINKS);
  expect(writes(database) - before).toBe(1);
  const db = new DatabaseSync(database);
  const rows = db.prepare("SELECT COUNT(*) AS n FROM events WHERE target_id = 'knowledge-record-missing'").get() as { n: number };
  db.close();
  expect(rows.n).toBe(2 * LINKS);
});
