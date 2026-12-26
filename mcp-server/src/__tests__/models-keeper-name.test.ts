import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { startKeyKeeper, type KeptService, type KeyKeeper } from "../models/key-keeper";

/** What a keeper does with the name a session's requests carry, seen as the service got it: header by header, as sent. */

const SECRET = "invented-credential";
const MESSAGES = "/v1/messages";
const COUNT = "/v1/messages/count_tokens";
const NAME = "billing script";
const PERSON_HEADERS = [
  "x-litellm-customer-id",
  "x-litellm-end-user-id",
  "x-litellm-customer-org-alias",
  "x-litellm-customer-team-id",
  "x-litellm-customer-member-id",
  "x-litellm-tags",
  "x-litellm-spend-logs-metadata",
];

interface Got {
  method: string;
  url: string;
  raw: [string, string][];
  trailers: string[];
}

let toClose: (() => Promise<void> | void)[];
let got: Got[];
let address: string;

beforeEach(async () => {
  toClose = [];
  got = [];
  const server: Server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      const raw = request.rawHeaders.reduce<[string, string][]>((pairs, text, at) => (at % 2 === 0 ? [...pairs, [text, request.rawHeaders[at + 1]]] : pairs), []);
      got.push({ method: request.method as string, url: request.url as string, raw, trailers: request.rawTrailers });
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
  });
  // Every header that arrives is read, so that none passes unseen.
  server.maxHeadersCount = 0;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  toClose.push(() => new Promise<void>((resolve) => (server.close(() => resolve()), server.closeAllConnections())));
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  for (const close of toClose.reverse()) await close();
});

async function keeperOf(extra: Partial<KeptService> = {}): Promise<KeyKeeper> {
  const keeper = await startKeyKeeper({
    address,
    credential: SECRET,
    credentialHeader: { "x-api-key": SECRET },
    passedOn: [`POST ${MESSAGES}`, `POST ${COUNT}`, "GET /v1/models"],
    knownQuery: ["beta=true", "limit=1000"],
    errorBody: (status, message) => ({ status, message }),
    onCredentialRefused: () => undefined,
    ...extra,
  });
  toClose.push(() => keeper.close());
  return keeper;
}

const named = (naming: Partial<NonNullable<KeptService["naming"]>> = {}): Promise<KeyKeeper> => keeperOf({ naming: { header: "X-Person", name: NAME, takenOut: ["X-Cost_Heading"], ...naming } });

interface Asked {
  method?: string;
  path?: string;
  headers?: [string, string][];
  /** Sent as a body in chunks, with these after it. */
  trailers?: [string, string][];
}

/** The bytes of one request, written by hand so that a header can stand twice and in any capitals. */
function bytesOf(keeper: KeyKeeper, { method = "POST", path = MESSAGES, headers = [], trailers }: Asked, isLast: boolean): string {
  const lines = [`${method} ${path} HTTP/1.1`, "Host: 127.0.0.1", `x-api-key: ${keeper.pass}`, ...headers.map(([name, value]) => `${name}: ${value}`), ...(isLast ? ["Connection: close"] : [])];
  if (trailers === undefined) return [...lines, "Content-Length: 2", "", "{}"].join("\r\n");
  return [...lines, "Transfer-Encoding: chunked", "", "2", "{}", "0", ...trailers.map(([name, value]) => `${name}: ${value}`), "", ""].join("\r\n");
}

/** The requests one after another on one connection, and the statuses that came back. */
async function ask(keeper: KeyKeeper, ...requests: Asked[]): Promise<number[]> {
  const { port, hostname } = new URL(keeper.address);
  const socket = connect(Number(port), hostname);
  const chunks: Buffer[] = [];
  socket.on("data", (chunk) => chunks.push(chunk));
  socket.write(requests.map((request, at) => bytesOf(keeper, request, at === requests.length - 1)).join(""));
  await once(socket, "close");
  return [...Buffer.concat(chunks).toString().matchAll(/HTTP\/1\.1 (\d{3})/g)].map((match) => Number(match[1]));
}

const fold = (name: string): string => name.toLowerCase().replaceAll("_", "-");

/** Each header the service got under any spelling of one of these names. */
const under = (request: Got, ...names: string[]): [string, string][] => request.raw.filter(([name]) => names.map(fold).includes(fold(name)));

const shouted = (name: string): string => name.toUpperCase();
const lowLined = (name: string): string => name.replaceAll("-", "_");

describe("a named session's requests", () => {
  it.each<[string, Asked]>([
    ["a message", {}],
    ["a count of tokens", { path: COUNT }],
    ["the list of models", { method: "GET", path: "/v1/models" }],
  ])("carry the name once, under the setting's spelling: %s", async (_what, request) => {
    expect(await ask(await named(), request)).toEqual([200]);
    expect(under(got[0], "x-person")).toEqual([["X-Person", NAME]]);
  });

  const lies = ["x-person", "x-cost_heading", ...PERSON_HEADERS];

  it.each<[string, (name: string) => [string, string][]]>([
    ["as it is written", (name) => [[name, "other"]]],
    ["in capitals", (name) => [[shouted(name), "other"]]],
    ["with low lines", (name) => [[lowLined(name), "other"]]],
    ["with hyphens", (name) => [[fold(name), "other"]]],
    ["twice", (name) => [[name, "other"], [name, "another"]]],
    ["in two spellings at once", (name) => [[fold(name), "other"], [lowLined(shouted(name)), "another"]]],
    ["and named in the connection's header", (name) => [[name, "other"], ["Connection", name]]],
  ])("hear nothing of what the session sends %s", async (_what, sent) => {
    const keeper = await named();
    for (const lie of lies) expect(await ask(keeper, { headers: sent(lie) })).toEqual([200]);
    for (const request of got) {
      expect(under(request, ...lies)).toEqual([["X-Person", NAME]]);
      expect(request.raw.map(([, value]) => value).join()).not.toContain("other");
    }
  });

  it("take out what a setting written with low lines or capitals names", async () => {
    const keeper = await named({ header: "X_Person", takenOut: ["X_COST_HEADING"] });
    await ask(keeper, { headers: [["x-person", "other"], ["x-cost-heading", "other"]] });
    expect(under(got[0], "x-person", "x-cost-heading")).toEqual([["X_Person", NAME]]);
  });

  it("carry the keeper's name over every request of a kept connection", async () => {
    const statuses = await ask(await named(), {}, { headers: [["X-Person", "other"]] }, { headers: [["x_litellm_end_user_id", "other"]] });
    expect(statuses).toEqual([200, 200, 200]);
    for (const request of got) expect(under(request, "x-person", ...PERSON_HEADERS)).toEqual([["X-Person", NAME]]);
  });

  it("carry nothing on in the trailers of a body in chunks", async () => {
    await ask(await named(), { trailers: [["x-person", "other"], ["x-litellm-customer-id", "other"]] });
    expect(got[0].trailers).toEqual([]);
    expect(under(got[0], "x-person", ...PERSON_HEADERS)).toEqual([["X-Person", NAME]]);
  });

  it("carry nothing on in headers past the count Node reads", async () => {
    const filler = Array.from({ length: 1100 }, (_, at): [string, string] => [`h${at}`, "1"]);
    expect(await ask(await named(), { headers: [...filler, ["x-person", "other"], ["x-litellm-customer-id", "other"]] })).toEqual([200]);
    expect(under(got[0], "x-person", ...PERSON_HEADERS)).toEqual([["X-Person", NAME]]);
  });

  it.each<[string, string]>([
    [`${MESSAGES}?beta=true`, `${MESSAGES}?beta=true`],
    [`${MESSAGES}?user=other`, MESSAGES],
    [`${MESSAGES}?beta=true&user=other&x-person=other`, `${MESSAGES}?beta=true`],
    [`${MESSAGES}?beta=true&beta=true`, `${MESSAGES}?beta=true`],
    [`${MESSAGES}?beta=%74rue`, MESSAGES],
    [`${MESSAGES}?b%65ta=true`, MESSAGES],
    [`${MESSAGES}?beta=true;user=other`, MESSAGES],
    [`${MESSAGES}?beta=true?user=other`, MESSAGES],
    [`${MESSAGES}?beta=TRUE&`, MESSAGES],
  ])("keep of the address %s only what the command line sends", async (sent, arrived) => {
    await ask(await named(), { path: sent });
    expect(got[0].url).toBe(arrived);
  });

  it("never put the name where the credential goes, whatever the header is called", async () => {
    for (const header of ["x-api-key", "X-API-Key"]) await ask(await named({ header }), {});
    for (const request of got) expect(under(request, "x-api-key").map(([, value]) => value)).toEqual([SECRET]);
  });
});

describe("a session without a name, with the header set", () => {
  it("has the same headers taken out, nothing put in and its address left", async () => {
    const keeper = await named({ name: undefined });
    await ask(keeper, { path: `${MESSAGES}?user=kept`, headers: [["X-Person", "other"], ["x_cost_heading", "other"], ...PERSON_HEADERS.map((name): [string, string] => [name, "other"])] });
    expect(under(got[0], "x-person", "x-cost-heading", ...PERSON_HEADERS)).toEqual([]);
    expect(got[0].url).toBe(`${MESSAGES}?user=kept`);
  });
});

describe("without the header set", () => {
  const sent: [string, string][] = [["X-Person", "own"], ["X_LiteLLM_Customer_Id", "own"], ["x-litellm-tags", "own"], ["X-Cost-Heading", "own"]];
  /** The headers as they arrive, without the address of the service, which differs from run to run. */
  const arrived = (request: Got): [string, string][] => request.raw.filter(([name]) => name.toLowerCase() !== "host");

  it("passes on the same headers in the same order and the address whole, a name on the session or not", async () => {
    await ask(await keeperOf(), { path: `${MESSAGES}?user=own`, headers: sent });
    await ask(await keeperOf({ naming: { name: NAME, takenOut: [] } }), { path: `${MESSAGES}?user=own`, headers: sent });
    // Node hands the keeper each header's name in small letters, as it did before.
    const before: [string, string][] = [["x-person", "own"], ["x_litellm_customer_id", "own"], ["x-litellm-tags", "own"], ["x-cost-heading", "own"], ["content-length", "2"], ["x-api-key", SECRET], ["Connection", "keep-alive"]];
    expect(got.map(arrived)).toEqual([before, before]);
    expect(got.map((request) => request.url)).toEqual([`${MESSAGES}?user=own`, `${MESSAGES}?user=own`]);
  });

  it("takes out the further headers the setting names, and no other", async () => {
    await ask(await keeperOf({ naming: { takenOut: ["X-Cost_Heading"] } }), { headers: sent });
    expect(under(got[0], "x-cost-heading")).toEqual([]);
    expect(under(got[0], "x-person", ...PERSON_HEADERS).map(([name]) => name)).toEqual(["x-person", "x_litellm_customer_id", "x-litellm-tags"]);
  });
});
