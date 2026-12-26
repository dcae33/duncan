import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";

/**
 * The server of a host a program runs. Everybody comes from this machine, so no address tells one
 * sender from another: a connection that has not shown the pass is held for a short time among at most
 * a fixed number, the oldest given up first, and one that has shown it is never counted among them.
 * What Node answers before a request is read names nothing.
 */

export interface ProgramLimits {
  headerBytes: number;
  bodyBytes: number;
  headersMs: number;
  requestMs: number;
  keepAliveMs: number;
  strangerMs: number;
  strangers: number;
}

export const PROGRAM_LIMITS: ProgramLimits = {
  headerBytes: 16 * 1024,
  bodyBytes: 1024 * 1024,
  headersMs: 10_000,
  requestMs: 30_000,
  keepAliveMs: 5_000,
  strangerMs: 5_000,
  // A program that comes with hundreds of connections at once holds these places too until its heads are read.
  strangers: 512,
};

export interface ProgramServerOptions {
  /** Told of each refusal to somebody without the pass. */
  refused: () => void;
  limits?: Partial<ProgramLimits>;
}

export interface ProgramServer {
  server: Server;
  limits: ProgramLimits;
  /** A request of this connection showed the pass: it gives up its stranger's place. */
  admit: (request: IncomingMessage) => void;
  close: () => void;
}

const faultStatus = (code: string | undefined): string =>
  code === "HPE_HEADER_OVERFLOW" ? "431 Request Header Fields Too Large" : code === "ERR_HTTP_REQUEST_TIMEOUT" ? "408 Request Timeout" : "400 Bad Request";

export function createProgramServer(options: ProgramServerOptions, isProgram: (request: IncomingMessage) => boolean, onRequest: (request: IncomingMessage, response: ServerResponse) => void): ProgramServer {
  const limits = { ...PROGRAM_LIMITS, ...options.limits };
  const server = createServer(
    {
      maxHeaderSize: limits.headerBytes,
      headersTimeout: limits.headersMs,
      requestTimeout: limits.requestMs,
      keepAliveTimeout: limits.keepAliveMs,
      connectionsCheckingInterval: Math.min(1000, limits.headersMs),
      // Node would refuse a request with no host name itself, and that refusal would not be counted.
      requireHostHeader: false,
    },
    onRequest,
  );
  // The size bounds the head; a bound on the count would hide headers, a second pass among them.
  server.maxHeadersCount = 0;

  /** Connections that have not shown the pass, oldest first. */
  const strangers = new Map<Duplex, NodeJS.Timeout>();
  const leave = (socket: Duplex): void => {
    clearTimeout(strangers.get(socket));
    strangers.delete(socket);
  };
  const giveUp = (socket: Duplex): void => {
    leave(socket);
    options.refused();
    socket.destroy();
  };
  server.prependListener("connection", (socket: Socket) => {
    if (strangers.size >= limits.strangers) giveUp(strangers.keys().next().value as Duplex);
    strangers.set(socket, setTimeout(() => giveUp(socket), limits.strangerMs).unref());
    socket.once("close", () => leave(socket));
  });

  server.on("clientError", (error: NodeJS.ErrnoException, socket) => {
    if (!strangers.has(socket) || !socket.writable) {
      socket.destroy();
      return;
    }
    leave(socket);
    options.refused();
    socket.end(`HTTP/1.1 ${faultStatus(error.code)}\r\nConnection: close\r\n\r\n`, () => socket.destroy());
  });
  // A proxy is not offered: ended without a word. A request to change the protocol has no listener, so it is read as any other.
  server.on("connect", (_request: IncomingMessage, socket: Duplex) => giveUp(socket));
  server.on("checkContinue", (request, response) => {
    if (isProgram(request)) response.writeContinue();
    onRequest(request, response);
  });
  server.on("checkExpectation", onRequest);

  return {
    server,
    limits,
    admit: (request) => leave(request.socket),
    close: () => {
      for (const socket of [...strangers.keys()]) {
        leave(socket);
        socket.destroy();
      }
    },
  };
}
