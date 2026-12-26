import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { Agent as HttpAgent, createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream";
import zlib from "node:zlib";
import { decodeForInjection } from "../utils/decode-body.js";
import { foldedHeader } from "../utils/header-names.js";
import { hideCredential } from "./credential.js";

/**
 * Stands between one session and the model service, so the session never holds the credential: it has
 * an address on this machine and a pass, and its requests go on with the credential in the pass's
 * place. Without the pass nothing is sent on. It logs nothing.
 */

export interface KeptService {
  /** With any path it has, and no slash at its end. */
  address: string;
  credential: string;
  /** The header the credential goes in, with it. */
  credentialHeader: Record<string, string>;
  /** What is passed on, each a method and a path. */
  passedOn: readonly string[];
  /** An error as the service would word it. */
  errorBody: (status: number, message: string) => unknown;
  /** Called once, when the service first refuses the credential. */
  onCredentialRefused: () => void;
  /** What the service is told of whom the session is for; absent where it is told nothing. */
  naming?: KeptNaming;
  /** The entries of a query that a named session's address keeps, each as written. */
  knownQuery?: readonly string[];
}

export interface KeptNaming {
  /** The header the name goes in; without it no name is sent. */
  header?: string;
  name?: string;
  /** Further headers no session may send. */
  takenOut: readonly string[];
}

export interface KeyKeeper {
  address: string;
  pass: string;
  /** For a sandboxed session: the socket the keeper listens on, given to the sandbox as a door at the address's port. */
  door?: { name: string; port: number; socket: string };
  close: () => Promise<void>;
}

export interface KeeperPlace {
  /** The port of the address inside the sandbox, which has a loopback of its own. */
  port: number;
  /** Where the keeper makes its folder, which only the starter's user can enter; the system's temporary folder when absent. */
  parent?: string;
}

/** The port a sandboxed session's keeper answers at inside. Any port would do: the sandbox's loopback is its own. */
export const KEEPER_DOOR_PORT = 4100;

/** What a session may carry of its own to prove who it is. */
const CREDENTIAL_HEADERS = ["x-api-key", "authorization", "cookie"];

/** The headers of one connection, to which each message may add in its own `connection`. */
const CONNECTION_HEADERS = ["connection", "host", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade"];

/**
 * The headers a LiteLLM gateway reads whom a request is for, or the heading its cost goes under, from
 * before any header it was set to read. From https://docs.litellm.ai/docs/proxy/request_headers and the
 * pages /customers, /cost_tracking and /request_tags beside it, read 2026-12-26.
 */
const GATEWAY_PERSON_HEADERS = [
  "x-litellm-customer-id",
  "x-litellm-end-user-id",
  "x-litellm-customer-org-alias",
  "x-litellm-customer-member-id",
  // On none of the pages read; taken out in case a release reads it.
  "x-litellm-customer-team-id",
  "x-litellm-tags",
  "x-litellm-spend-logs-metadata",
];

const UNAUTHORIZED = 401;

function carriedOver(headers: IncomingHttpHeaders): OutgoingHttpHeaders {
  const ofConnection = [...CONNECTION_HEADERS, ...(headers.connection ?? "").split(",").map((name) => name.trim().toLowerCase())];
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !ofConnection.includes(name)));
}

/** The headers a session may not send itself, in their folded names. */
function notTheSessions({ header, takenOut }: KeptNaming): Set<string> {
  return new Set([...(header === undefined ? [] : [header, ...GATEWAY_PERSON_HEADERS]), ...takenOut].map(foldedHeader));
}

/** The address with no entry of its query but the known ones, each once. */
function withKnownQuery(url: string, known: readonly string[]): string {
  const [path, ...query] = url.split("?");
  const kept = [...new Set(query.join("?").split("&"))].filter((entry) => known.includes(entry));
  return kept.length === 0 ? path : `${path}?${kept.join("&")}`;
}

const digestOf = (text: string): Buffer => createHash("sha256").update(text).digest();

const codeOf = (error: unknown): string => {
  const { code } = error as { code?: unknown };
  return typeof code === "string" ? ` (${code})` : "";
};

/** A body as text, or null when its encoding is not one that can be read. */
function textOf(body: Buffer, encoding: string | undefined): string | null {
  if (encoding !== "zstd") return decodeForInjection(body, encoding);
  try {
    // Not in every version of Node the product runs on.
    return zlib.zstdDecompressSync?.(body).toString("utf-8") ?? null;
  } catch {
    return null;
  }
}

/** On a port of this machine for an open session; on a socket in a folder of its own for a sandboxed one, so that nothing on the machine but that sandbox reaches it. */
export async function startKeyKeeper(service: KeptService, sandboxed?: KeeperPlace): Promise<KeyKeeper> {
  const pass = randomBytes(32).toString("hex");
  const passDigest = digestOf(pass);
  const { origin, protocol } = new URL(service.address);
  const [send, agent] = protocol === "https:" ? [httpsRequest, new HttpsAgent({ keepAlive: true })] : [httpRequest, new HttpAgent({ keepAlive: true })];
  const hide = (text: string): string => hideCredential(text, service.credential);
  let isCredentialRefused = false;
  const { header, name, takenOut = [] } = service.naming ?? {};
  const held = notTheSessions({ header, takenOut });
  const nameSent = header === undefined || name === undefined ? undefined : { [header]: name };

  // Digests are of one length, so the comparison says nothing of the pass, not even how long it is.
  const holdsPass = (headers: IncomingHttpHeaders): boolean =>
    [headers["x-api-key"], headers.authorization?.replace(/^Bearer /i, "")].some((given) => typeof given === "string" && timingSafeEqual(digestOf(given), passDigest));

  const refuse = (response: ServerResponse, status: number, message: string): void => {
    if (response.headersSent || response.destroyed) return void response.destroy();
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(service.errorBody(status, message)));
  };

  /** An error's answer is read to its end first, so that it can be rid of the credential. */
  async function relayError(answer: IncomingMessage, status: number, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    try {
      for await (const chunk of answer) chunks.push(chunk as Buffer);
    } catch (error) {
      return refuse(response, 502, `${origin} broke off${codeOf(error)}`);
    }
    if (response.destroyed) return;
    const body = Buffer.concat(chunks);
    const text = textOf(body, answer.headers["content-encoding"]);
    if (text === null) return refuse(response, status, `${origin} answered with status ${status}, in a form that cannot be read`);

    const headers = Object.fromEntries(Object.entries(carriedOver(answer.headers)).map(([name, value]) => [name, Array.isArray(value) ? value.map(hide) : hide(String(value))]));
    const isRepeated = hide(text) !== text;
    if (isRepeated) delete headers["content-encoding"];
    const sent = isRepeated ? Buffer.from(hide(text)) : body;
    response.writeHead(status, { ...headers, "content-length": sent.length });
    response.end(sent);
  }

  function relay(answer: IncomingMessage, response: ServerResponse): void {
    const status = answer.statusCode ?? 502;
    if (status === UNAUTHORIZED && !isCredentialRefused) {
      isCredentialRefused = true;
      service.onCredentialRefused();
    }
    if (status >= 400) return void relayError(answer, status, response);
    if (status >= 300) {
      answer.destroy();
      return refuse(response, 502, `${origin} answered with a redirect, which is not followed`);
    }
    response.writeHead(status, carriedOver(answer.headers));
    response.flushHeaders();
    // Either side that ends early ends the other, and an answer cut short is seen to be.
    pipeline(answer, response, () => undefined);
  }

  function passOn(request: IncomingMessage, response: ServerResponse): void {
    const headers = carriedOver(request.headers);
    for (const name of CREDENTIAL_HEADERS) delete headers[name];
    for (const sent of Object.keys(headers)) if (held.has(foldedHeader(sent))) delete headers[sent];
    // Without it Node would send a body of unknown length with nothing to mark its end.
    if (request.headers["transfer-encoding"] !== undefined) headers["transfer-encoding"] = "chunked";

    const url = request.url as string;
    const address = `${service.address}${nameSent === undefined ? url : withKnownQuery(url, service.knownQuery ?? [])}`;
    // The credential comes last, so that nothing put in before it takes its place.
    const onward = send(address, { method: request.method, agent, headers: { ...headers, ...nameSent, ...service.credentialHeader } });
    let isAnswered = false;
    onward.on("response", (answer) => {
      isAnswered = true;
      // Node stops listening to a connection answered before its question was all sent, so an error on it would be uncaught.
      answer.on("end", () => {
        if (!onward.writableFinished) onward.destroy();
      });
      relay(answer, response);
    });
    onward.on("error", (error) => {
      if (!isAnswered) refuse(response, 502, `${origin} did not answer${codeOf(error)}`);
    });
    response.on("close", () => {
      if (!response.writableFinished) onward.destroy();
    });
    request.on("error", () => onward.destroy());
    request.pipe(onward);
  }

  const server = createServer((request, response) => {
    // What was not read of a question would hold up the next one on the connection.
    response.on("close", () => request.unpipe().resume());
    const [path] = (request.url ?? "").split("?");
    if (!holdsPass(request.headers)) return refuse(response, UNAUTHORIZED, "the pass is not this session's");
    if (!service.passedOn.includes(`${request.method} ${path}`)) return refuse(response, 404, "this is not passed on to the model service");
    try {
      passOn(request, response);
    } catch (error) {
      // A credential that cannot be a header's value, for one; the message could quote it.
      refuse(response, 502, `the request could not be sent to ${origin}${codeOf(error)}`);
    }
  });
  // A session is quiet for long while its tools run, and its connection is to be there after.
  server.keepAliveTimeout = 0;

  const folder = sandboxed === undefined ? undefined : await mkdtemp(join(sandboxed.parent ?? tmpdir(), "duncan-keeper-"));
  const socket = folder === undefined ? undefined : join(folder, "keeper.sock");
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      if (socket === undefined) server.listen(0, "127.0.0.1", resolve);
      else server.listen(socket, resolve);
    });
  } catch (error) {
    agent.destroy();
    if (folder !== undefined) await rm(folder, { recursive: true, force: true });
    throw error;
  }
  const port = sandboxed?.port ?? (server.address() as AddressInfo).port;
  return {
    address: `http://127.0.0.1:${port}`,
    pass,
    ...(socket === undefined ? {} : { door: { name: "keeper", port, socket } }),
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
        agent.destroy();
      });
      if (folder !== undefined) await rm(folder, { recursive: true, force: true });
    },
  };
}
