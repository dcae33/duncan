import { randomUUID } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type RequestListener, type ServerResponse } from "node:http";
import { createServer as createEncryptedServer } from "node:https";
import type { AddressInfo } from "node:net";

/**
 * Stands in for the model service and for a gateway in front of it, on this machine alone, so a sign-in
 * is tested with nothing spent. It answers the list of models, a message (streamed or whole), a count of
 * tokens and, as the LiteLLM proxy does, what is known of a key.
 */

export interface StandInTokens {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheCreation?: number;
}

/** One answer to a message: a text, or the use of a tool with the words `saying` before it; `open` leaves its stream without an end. */
export type StandInReply = ({ text: string } | { tool: string; input: Record<string, unknown>; saying?: string }) & { tokens?: StandInTokens; open?: boolean };

/** A reply that depends on the text of the conversation's first user message, such as the paths a request names, or on the whole request, such as how many results of tools it holds. */
export type StandInReplyOf = (firstUserText: string, request: Record<string, unknown>) => StandInReply;

export interface StandInRefusal {
  status: number;
  body: Record<string, unknown>;
}

const refusal = (status: number, type: string, message: string): StandInRefusal => ({ status, body: { type: "error", error: { type, message } } });

/** What the service and a gateway answer, by what is wrong. */
export const CREDENTIAL_REFUSED = refusal(401, "authentication_error", "invalid x-api-key");
export const VENDOR_CREDIT_SPENT = refusal(400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.");
export const GATEWAY_BUDGET_SPENT: StandInRefusal = { status: 400, body: { error: { message: "Budget has been exceeded! Current cost: 5.01, Max budget: 5.0", type: "budget_exceeded", param: null, code: "400" } } };

export interface KeyBudget {
  spend: number;
  max_budget: number | null;
  budget_duration?: string;
  budget_reset_at?: string;
}

export interface StandInOptions {
  /** The models it has; a message for another is refused. */
  models?: string[];
  /** In order; the last one repeats. */
  replies?: (StandInReply | StandInReplyOf)[];
  /** The one credential it accepts; without it, any. */
  credential?: string;
  /** Given to every message in place of a reply. */
  refuseMessages?: StandInRefusal;
  /** false for a service that has no list of models. */
  hasModelList?: boolean;
  /** What it knows of a key's budget, or a function that gives it at each ask; without it, it cannot tell. */
  budget?: KeyBudget | (() => KeyBudget);
  /** Speaks only encrypted, with this key and certificate, as the vendor's hosts do. */
  encrypted?: { key: Buffer | string; cert: Buffer | string };
  /** What it answers a renewal of a subscription's sign-in with; without it, it has no such address. */
  renewal?: Record<string, unknown>;
}

export interface ReceivedRequest {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  /** The model asked for, by a request that names one. */
  model?: string;
}

export interface ModelStandIn {
  address: string;
  received: ReceivedRequest[];
  /** The body of each request for a message, which holds the conversation so far. */
  messageBodies: Record<string, unknown>[];
  close: () => Promise<void>;
}

type Json = Record<string, unknown>;

const bodyOf = async (request: IncomingMessage): Promise<Json> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf-8")) as Json;
  } catch {
    return {};
  }
};

const firstUserText = (body: Json): string => {
  const content = (body.messages as Json[] | undefined)?.find((message) => message.role === "user")?.content;
  return typeof content === "string" ? content : Array.isArray(content) ? (content as Json[]).map((block) => String(block.text ?? "")).join("\n") : "";
};

const credentialOf = (headers: IncomingHttpHeaders): string | undefined => (headers["x-api-key"] as string | undefined) ?? headers.authorization?.replace(/^Bearer /, "");

const answer = (response: ServerResponse, status: number, body: unknown): void => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

const usageOf = (tokens: StandInTokens = {}): Json => ({
  input_tokens: tokens.input ?? 10,
  output_tokens: tokens.output ?? 5,
  cache_read_input_tokens: tokens.cacheRead ?? 0,
  cache_creation_input_tokens: tokens.cacheCreation ?? 0,
});

const textBlock = (text: string): Json => ({ type: "text", text });
const blocksOf = (reply: StandInReply, toolUse: string): Json[] =>
  "text" in reply ? [textBlock(reply.text)] : [...(reply.saying === undefined ? [] : [textBlock(reply.saying)]), { type: "tool_use", id: toolUse, name: reply.tool, input: reply.input }];

function streamMessage(response: ServerResponse, message: Json, reply: StandInReply): void {
  const send = (type: string, data: Json): void => void response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  const usage = message.usage as Json;
  response.writeHead(200, { "content-type": "text/event-stream" });
  send("message_start", { message: { ...message, content: [], stop_reason: null, usage: { ...usage, output_tokens: 1 } } });
  for (const [index, block] of (message.content as Json[]).entries()) {
    send("content_block_start", { index, content_block: block.type === "text" ? textBlock("") : { ...block, input: {} } });
    if (reply.open === true) return;
    send("content_block_delta", { index, delta: block.type === "text" ? { type: "text_delta", text: block.text } : { type: "input_json_delta", partial_json: JSON.stringify(block.input) } });
    send("content_block_stop", { index });
  }
  send("message_delta", { delta: { stop_reason: message.stop_reason, stop_sequence: null }, usage });
  send("message_stop", {});
  response.end();
}

export async function startModelStandIn(options: StandInOptions = {}): Promise<ModelStandIn> {
  // As the service gives them: a name of a step is never given again, by which a reader of records tells a step from a copy.
  const series = randomUUID().slice(0, 8);
  const received: ReceivedRequest[] = [];
  const messageBodies: Json[] = [];
  const replies = options.replies ?? [{ text: "ok" }];
  let replied = 0;

  const listener: RequestListener = (request, response) => {
    void (async () => {
      const path = request.url ?? "/";
      const route = `${request.method} ${path.split("?")[0]}`;
      const body = await bodyOf(request);
      const model = typeof body.model === "string" ? body.model : undefined;
      received.push({ method: request.method ?? "", path, headers: { ...request.headers }, ...(model === undefined ? {} : { model }) });

      const refuse = ({ status, body: refused }: StandInRefusal): void => answer(response, status, refused);
      const notFound = (message: string): void => refuse(refusal(404, "not_found_error", message));
      if (route === "POST /v1/oauth/token" && options.renewal !== undefined) return answer(response, 200, options.renewal);
      const isKnown = ["GET /v1/models", "POST /v1/messages", "POST /v1/messages/count_tokens", "GET /key/info"].includes(route);
      if (!isKnown || (route === "GET /v1/models" && options.hasModelList === false)) return notFound("Not found");
      if (options.credential !== undefined && credentialOf(request.headers) !== options.credential) return refuse(CREDENTIAL_REFUSED);

      if (route === "GET /v1/models") return answer(response, 200, { data: (options.models ?? []).map((id) => ({ type: "model", id, display_name: id })), has_more: false });
      if (route === "GET /key/info") {
        if (options.budget === undefined) return notFound("Not found");
        return answer(response, 200, { key: "hashed", info: { key_name: "stand-in", models: options.models ?? [], ...(typeof options.budget === "function" ? options.budget() : options.budget) } });
      }
      if (options.models !== undefined && (model === undefined || !options.models.includes(model))) return notFound(`model: ${model}`);
      const next = replies[Math.min(replied, replies.length - 1)];
      const reply = typeof next === "function" ? next(firstUserText(body), body) : next;
      if (route === "POST /v1/messages") messageBodies.push(body);
      if (route === "POST /v1/messages/count_tokens") return answer(response, 200, { input_tokens: reply.tokens?.input ?? 10 });
      if (options.refuseMessages !== undefined) return refuse(options.refuseMessages);

      replied += 1;
      const message = { id: `msg_${replied}`, type: "message", role: "assistant", model, content: blocksOf(reply, `toolu_${series}_${replied}`), stop_reason: "text" in reply ? "end_turn" : "tool_use", stop_sequence: null, usage: usageOf(reply.tokens) };
      if (body.stream === true) streamMessage(response, message, reply);
      else answer(response, 200, message);
    })();
  };
  const server = options.encrypted === undefined ? createServer(listener) : createEncryptedServer(options.encrypted, listener);

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    address: `${options.encrypted === undefined ? "http" : "https"}://127.0.0.1:${(server.address() as AddressInfo).port}`,
    received,
    messageBodies,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
