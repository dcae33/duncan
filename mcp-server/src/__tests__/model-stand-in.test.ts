import { CREDENTIAL_REFUSED, GATEWAY_BUDGET_SPENT, VENDOR_CREDIT_SPENT, startModelStandIn, type ModelStandIn, type StandInOptions } from "./helpers/model-stand-in";

let standIn: ModelStandIn;
const start = async (options?: StandInOptions): Promise<void> => void (standIn = await startModelStandIn(options));
afterEach(() => standIn.close());

const post = (path: string, body: Record<string, unknown>, headers: Record<string, string> = {}): Promise<Response> =>
  fetch(`${standIn.address}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ messages: [{ role: "user", content: "a private question" }], ...body }) });
const get = async (path: string, headers: Record<string, string> = {}): Promise<[number, Record<string, unknown>]> => {
  const response = await fetch(`${standIn.address}${path}`, { headers });
  return [response.status, (await response.json()) as Record<string, unknown>];
};

interface StreamEvent {
  type: string;
  message?: { model: string; usage: Record<string, number> };
  content_block?: Record<string, unknown>;
  delta?: Record<string, unknown>;
  usage?: Record<string, number>;
}
const eventsOf = async (response: Response): Promise<StreamEvent[]> =>
  (await response.text()).split("\n").filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6)) as StreamEvent);

describe("the stand-in for the model service", () => {
  it("listens on this machine alone and lists its models", async () => {
    await start({ models: ["small", "large"] });
    expect(standIn.address).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(await get("/v1/models")).toMatchObject([200, { data: [{ id: "small" }, { id: "large" }], has_more: false }]);
    await standIn.close();
    await start({ hasModelList: false });
    expect((await get("/v1/models"))[0]).toBe(404);
  });

  it("streams its replies in order, with the tokens the test chose, and repeats the last", async () => {
    await start({ replies: [{ tool: "Bash", input: { command: "env" }, tokens: { input: 100, output: 20, cacheRead: 3, cacheCreation: 4 } }, { text: "done" }] });
    const first = await eventsOf(await post("/v1/messages", { model: "small", stream: true }));
    expect(first.map((event) => event.type)).toEqual(["message_start", "content_block_start", "content_block_delta", "content_block_stop", "message_delta", "message_stop"]);
    expect(first[0].message).toMatchObject({ model: "small", usage: { input_tokens: 100, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 } });
    expect(first[1].content_block).toMatchObject({ type: "tool_use", name: "Bash" });
    expect(JSON.parse(String(first[2].delta?.partial_json))).toEqual({ command: "env" });
    expect(first[4]).toMatchObject({ delta: { stop_reason: "tool_use" }, usage: { output_tokens: 20 } });

    for (let time = 0; time < 2; time += 1) {
      const next = await eventsOf(await post("/v1/messages?beta=true", { model: "small", stream: true }));
      expect(next[2].delta).toEqual({ type: "text_delta", text: "done" });
      expect(next[4].delta).toMatchObject({ stop_reason: "end_turn" });
    }
  });

  it("answers a message that is not streamed, and counts tokens without using up a reply", async () => {
    await start({ replies: [{ text: "first", tokens: { input: 42 } }, { text: "second" }] });
    expect(await (await post("/v1/messages/count_tokens", { model: "small" })).json()).toEqual({ input_tokens: 42 });
    expect(await (await post("/v1/messages", { model: "small" })).json()).toMatchObject({ role: "assistant", content: [{ type: "text", text: "first" }], usage: { input_tokens: 42 } });
  });

  it("refuses a credential, and takes the right one in either header", async () => {
    await start({ credential: "right", models: ["small"] });
    const refused = await post("/v1/messages", { model: "small" }, { "x-api-key": "wrong" });
    expect([refused.status, await refused.json()]).toEqual([401, CREDENTIAL_REFUSED.body]);
    expect((await get("/v1/models"))[0]).toBe(401);
    expect((await post("/v1/messages", { model: "small" }, { "x-api-key": "right" })).status).toBe(200);
    expect((await get("/v1/models", { authorization: "Bearer right" }))[0]).toBe(200);
  });

  it.each([GATEWAY_BUDGET_SPENT, VENDOR_CREDIT_SPENT])("refuses a message when the budget is spent, and still lists its models", async (refuseMessages) => {
    await start({ refuseMessages, models: ["small"] });
    const refused = await post("/v1/messages", { model: "small", stream: true });
    expect([refused.status, await refused.json()]).toEqual([400, refuseMessages.body]);
    expect((await get("/v1/models"))[0]).toBe(200);
  });

  it("refuses a model it lacks", async () => {
    await start({ models: ["small"] });
    const refused = await post("/v1/messages", { model: "large" });
    expect([refused.status, await refused.json()]).toMatchObject([404, { error: { type: "not_found_error", message: "model: large" } }]);
  });

  it("answers for a key's budget as the LiteLLM proxy does, or says it cannot", async () => {
    await start({ budget: { spend: 1.25, max_budget: 5, budget_duration: "30d", budget_reset_at: "2027-01-01T00:00:00Z" } });
    expect(await get("/key/info")).toMatchObject([200, { info: { spend: 1.25, max_budget: 5, budget_reset_at: "2027-01-01T00:00:00Z" } }]);
    await standIn.close();
    await start();
    expect((await get("/key/info"))[0]).toBe(404);
  });

  it("keeps the path, the headers and the model of what it received, and nothing else of the body", async () => {
    await start();
    await post("/v1/messages?beta=true", { model: "small" }, { "x-api-key": "invented" });
    await get("/anything/else");
    expect(standIn.received).toMatchObject([
      { method: "POST", path: "/v1/messages?beta=true", model: "small", headers: { "x-api-key": "invented" } },
      { method: "GET", path: "/anything/else" },
    ]);
    expect(Object.keys(standIn.received[0]).sort()).toEqual(["headers", "method", "model", "path"]);
    expect(JSON.stringify(standIn.received)).not.toContain("private question");
  });

  it("closes with a stream open", async () => {
    await start({ replies: [{ text: "never ends", open: true }] });
    const response = await post("/v1/messages", { model: "small", stream: true });
    expect(response.status).toBe(200);
    const reading = response.text().catch(() => "cut");
    await standIn.close();
    expect(await reading).toBe("cut");
  });
});
