import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Agent as HttpAgent, createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import type { AddressInfo } from "node:net";
import { pipeline } from "node:stream";
import zlib from "node:zlib";
import { decodeForInjection } from "../annotate/inject.js";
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
}

export interface KeyKeeper {
  address: string;
  pass: string;
  close: () => Promise<void>;
}

/** What a session may carry of its own to prove who it is. */
const CREDENTIAL_HEADERS = ["x-api-key", "authorization", "cookie"];

/** The headers of one connection, to which each message may add in its own `connection`. */
const CONNECTION_HEADERS = ["connection", "host", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade"];

const UNAUTHORIZED = 401;

function carriedOver(headers: IncomingHttpHeaders): OutgoingHttpHeaders {
  const ofConnection = [...CONNECTION_HEADERS, ...(headers.connection ?? "").split(",").map((name) => name.trim().toLowerCase())];
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !ofConnection.includes(name)));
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

export async function startKeyKeeper(service: KeptService): Promise<KeyKeeper> {
  const pass = randomBytes(32).toString("hex");
  const passDigest = digestOf(pass);
  const { origin, protocol } = new URL(service.address);
  const [send, agent] = protocol === "https:" ? [httpsRequest, new HttpsAgent({ keepAlive: true })] : [httpRequest, new HttpAgent({ keepAlive: true })];
  const hide = (text: string): string => hideCredential(text, service.credential);
  let isCredentialRefused = false;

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
    // Without it Node would send a body of unknown length with nothing to mark its end.
    if (request.headers["transfer-encoding"] !== undefined) headers["transfer-encoding"] = "chunked";

    const onward = send(`${service.address}${request.url}`, { method: request.method, agent, headers: { ...headers, ...service.credentialHeader } });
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

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    pass,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
        agent.destroy();
      }),
  };
}
