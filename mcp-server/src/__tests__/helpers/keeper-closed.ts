import { randomBytes } from "node:crypto";
import type { KeyKeeper } from "../../models/key-keeper";

/** What a keeper answers to its own pass on a path it does not pass on; another keeper or program on the port answers otherwise. */
const KEEPER_OWN_ANSWER = "this is not passed on to the model service";

/**
 * Throws when the keeper still answers as itself. A closed keeper's port may be given to another
 * program at once, so an answer from the port alone proves nothing.
 */
export async function expectKeeperClosed(keeper: KeyKeeper): Promise<void> {
  let answer: Response;
  try {
    answer = await fetch(`${keeper.address}/keeper-closed-${randomBytes(8).toString("hex")}`, { headers: { "x-api-key": keeper.pass } });
  } catch {
    return;
  }
  const body = await answer.text().catch(() => "");
  if (answer.status === 404 && body.includes(KEEPER_OWN_ANSWER)) throw new Error(`the keeper at ${keeper.address} still answers`);
}
