import { createServer, type Server } from "node:http";
import { startKeyKeeper, type KeyKeeper, type KeptService } from "../models/key-keeper";
import { expectKeeperClosed } from "./helpers/keeper-closed";

const SERVICE: KeptService = {
  address: "http://127.0.0.1:9",
  credential: "invented-credential",
  credentialHeader: { "x-api-key": "invented-credential" },
  passedOn: ["POST /v1/messages"],
  errorBody: (status, message) => ({ type: "error", error: { status, message } }),
  onCredentialRefused: () => undefined,
};

const openKeepers: KeyKeeper[] = [];
const openServers: Server[] = [];

afterEach(async () => {
  await Promise.all(openKeepers.splice(0).map((keeper) => keeper.close()));
  await Promise.all(openServers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

function listen(port: number): Promise<Server | undefined> {
  const server = createServer((_request, response) => response.end("a program that is not the keeper"));
  return new Promise((resolve) => {
    server.once("error", () => resolve(undefined));
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

/** A closed keeper whose port a plain server holds; a port another program took first is tried again with a fresh keeper. */
async function closedKeeperWithStranger(): Promise<KeyKeeper> {
  for (;;) {
    const keeper = await startKeyKeeper(SERVICE);
    await keeper.close();
    const stranger = await listen(Number(new URL(keeper.address).port));
    if (stranger === undefined) continue;
    openServers.push(stranger);
    return keeper;
  }
}

describe("the check of a closed keeper", () => {
  it("fails for a keeper left open", async () => {
    const keeper = await startKeyKeeper(SERVICE);
    openKeepers.push(keeper);
    await expect(expectKeeperClosed(keeper)).rejects.toThrow("still answers");
  });

  it("passes for a closed keeper whose port a plain server then holds", async () => {
    const keeper = await closedKeeperWithStranger();
    await expect(expectKeeperClosed(keeper)).resolves.toBeUndefined();
  });

  it("passes for a closed keeper whose port nothing holds", async () => {
    const keeper = await startKeyKeeper(SERVICE);
    await keeper.close();
    await expect(expectKeeperClosed(keeper)).resolves.toBeUndefined();
  });

  it("is needed: a check that asks for a refused connection fails on a closed keeper whose port a plain server holds", async () => {
    const keeper = await closedKeeperWithStranger();
    await expect(fetch(keeper.address)).resolves.toBeInstanceOf(Response);
  });
});
