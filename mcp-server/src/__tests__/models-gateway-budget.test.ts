import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readGatewayBudget } from "../models/gateway-budget";
import { joinModelSetting, type ModelSetting } from "../workspaces/model-setting";
import { startModelStandIn, type ModelStandIn, type StandInOptions } from "./helpers/model-stand-in";

const KEY = "invented-budget-key";
let standIn: ModelStandIn | undefined;
let server: Server | undefined;

afterEach(async () => {
  await standIn?.close();
  standIn = undefined;
  await new Promise<void>((resolve) => {
    if (server === undefined) return resolve();
    server.close(() => resolve());
    server.closeAllConnections();
  });
  server = undefined;
});

const settingFor = (address: string, extra: Partial<ModelSetting> = {}): Pick<ModelSetting, "signIn" | "address" | "credentialKind" | "budgetPath" | "namesSet"> => ({
  signIn: "gateway",
  address,
  credentialKind: "bearer",
  namesSet: {},
  ...extra,
});

async function serve(options: StandInOptions): Promise<string> {
  standIn = await startModelStandIn({ credential: KEY, ...options });
  return standIn.address;
}

/** A gateway of the test's own, for the answers the stand-in does not give. */
async function listen(handler: Parameters<typeof createServer>[1]): Promise<{ address: string; seen: string[] }> {
  const seen: string[] = [];
  server = createServer((request, response) => {
    seen.push(`${request.method} ${request.url}`);
    handler?.(request, response);
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  return { address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

describe("a gateway's budget", () => {
  it("is known with room: what is spent, the most, and what is left, read with the key itself", async () => {
    const address = await serve({ budget: { spend: 1.25, max_budget: 5 } });
    expect(await readGatewayBudget({ setting: settingFor(address), credential: KEY })).toEqual({ known: true, spentUsd: 1.25, maxUsd: 5, leftUsd: 3.75 });
    expect(standIn?.received.map((request) => `${request.method} ${request.path}`)).toEqual(["GET /key/info"]);
    expect(standIn?.received[0].headers.authorization).toBe(`Bearer ${KEY}`);
  });

  it("sends an API key in the other header", async () => {
    const address = await serve({ budget: { spend: 0, max_budget: 5 } });
    await readGatewayBudget({ setting: settingFor(address, { credentialKind: "api-key" }), credential: KEY });
    expect(standIn?.received[0].headers["x-api-key"]).toBe(KEY);
  });

  it("is known and spent: nothing left, and never a negative amount", async () => {
    const address = await serve({ budget: { spend: 5.01, max_budget: 5 } });
    expect(await readGatewayBudget({ setting: settingFor(address), credential: KEY })).toEqual({ known: true, spentUsd: 5.01, maxUsd: 5, leftUsd: 0 });
  });

  it("is not known when the key has no budget set, with the reason", async () => {
    const address = await serve({ budget: { spend: 3, max_budget: null } });
    const budget = await readGatewayBudget({ setting: settingFor(address), credential: KEY });
    expect(budget).toMatchObject({ known: false, reason: expect.stringContaining("no budget") });
  });

  it("is not known when the gateway has no such path", async () => {
    const address = await serve({});
    expect(await readGatewayBudget({ setting: settingFor(address), credential: KEY })).toMatchObject({ known: false, reason: expect.stringContaining("status 404") });
  });

  it("is not known when the gateway answers in another shape, never read as nothing spent", async () => {
    for (const body of [{ budget: 5 }, { info: "text" }, { info: { spend: "1", max_budget: 5 } }, { info: { max_budget: 5 } }, { info: { spend: -1, max_budget: 5 } }, []]) {
      const { address } = await listen((_request, response) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(body));
      });
      const budget = await readGatewayBudget({ setting: settingFor(address), credential: KEY });
      expect(budget).toMatchObject({ known: false });
      await new Promise<void>((resolve) => {
        server?.close(() => resolve());
        server?.closeAllConnections();
      });
    }
  });

  it("is not known when the answer is not JSON", async () => {
    const { address } = await listen((_request, response) => response.end("<html>"));
    expect(await readGatewayBudget({ setting: settingFor(address), credential: KEY })).toMatchObject({ known: false });
  });

  it("is not known when the key is refused", async () => {
    const address = await serve({ budget: { spend: 0, max_budget: 5 } });
    expect(await readGatewayBudget({ setting: settingFor(address), credential: "another" })).toMatchObject({ known: false, reason: expect.stringContaining("refused the key (status 401)") });
  });

  it("is not known when the gateway says nothing, after the time given", async () => {
    const { address } = await listen(() => undefined);
    const started = Date.now();
    const budget = await readGatewayBudget({ setting: settingFor(address), credential: KEY, timeoutMs: 200 });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(budget).toMatchObject({ known: false, reason: expect.stringContaining("did not answer within 0.2 seconds") });
  });

  it("is not known when nothing listens, and the reason holds no credential", async () => {
    const { address } = await listen(() => undefined);
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    const budget = await readGatewayBudget({ setting: settingFor(address), credential: KEY });
    expect(budget.known).toBe(false);
    expect(JSON.stringify(budget)).not.toContain(KEY);
  });

  it("follows no redirect, so the key goes to no other address", async () => {
    const elsewhere = await listen((_request, response) => response.end(JSON.stringify({ info: { spend: 0, max_budget: 5 } })));
    const other = elsewhere.address;
    const first = server;
    server = undefined;
    const { address } = await listen((_request, response) => {
      response.writeHead(302, { location: `${other}/key/info` });
      response.end();
    });
    const budget = await readGatewayBudget({ setting: settingFor(address), credential: KEY });
    expect(budget).toMatchObject({ known: false, reason: expect.stringContaining("redirect") });
    expect(elsewhere.seen).toEqual([]);
    await new Promise<void>((resolve) => {
      first?.close(() => resolve());
      first?.closeAllConnections();
    });
  });

  it("asks the path the setting names in place of the proxy's own", async () => {
    const { address, seen } = await listen((_request, response) => response.end(JSON.stringify({ info: { spend: 1, max_budget: 2 } })));
    const budget = await readGatewayBudget({ setting: settingFor(address, { budgetPath: "/budget/mine" }), credential: KEY });
    expect(budget).toMatchObject({ known: true, leftUsd: 1 });
    expect(seen).toEqual(["GET /budget/mine"]);
  });
});

describe("the budget path as a setting", () => {
  const machine = { signIn: "gateway", credentialFile: "/c/key", credentialKind: "bearer", address: "https://gateway.example.com", confirmedAddress: "https://gateway.example.com" };

  it("is part of a gateway's setting when given, and absent when not", () => {
    expect(joinModelSetting({ ...machine, budgetPath: "/budget/mine" }, []).setting?.budgetPath).toBe("/budget/mine");
    expect(joinModelSetting(machine, []).setting).not.toHaveProperty("budgetPath");
  });

  it.each(["budget", "/a?b=1", "/a#b", 5])("is refused as %j, by its field", (value) => {
    const { setting, problems } = joinModelSetting({ ...machine, budgetPath: value }, []);
    expect(setting).toBeNull();
    expect(problems.join(" ")).toContain("models.budgetPath");
  });
});
