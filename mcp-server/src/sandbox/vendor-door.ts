import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";

/**
 * The door of a session on the subscription, where Duncan holds no sign-in: it takes a request to
 * connect to a host, and passes the session's own encrypted connection on, unread, to a host on the
 * adapter's list at the port of encrypted traffic. Every other host and every other request is
 * refused, and the names it refused are kept for the session's result. It logs nothing of what passes.
 */

export const ENCRYPTED_PORT = 443;

export interface VendorDoorOptions {
  hosts: readonly string[];
  /** The port of the address inside the sandbox. */
  port: number;
  /** Where the door makes its folder, which only the starter's user can enter; the system's temporary folder when absent. */
  parent?: string;
  /** Where a listed host is reached: the tests give a stand-in's. */
  route?: (host: string, port: number) => { host: string; port: number };
}

export interface VendorDoor {
  /** The address the session is given for it, inside the sandbox. */
  address: string;
  door: { name: string; port: number; socket: string };
  /** What was asked for and refused, each once, as the session asked for it. */
  refused: () => string[];
  close: () => Promise<void>;
}

/** The host and port of a request to connect, or undefined when it does not name one plainly. */
function targetOf(request: IncomingMessage): { host: string; port: number } | undefined {
  const match = /^([a-z0-9.-]+):(\d{1,5})$/i.exec(request.url ?? "");
  return match === null ? undefined : { host: match[1].toLowerCase(), port: Number(match[2]) };
}

export async function startVendorDoor(options: VendorDoorOptions): Promise<VendorDoor> {
  const refused = new Set<string>();
  const open = new Set<Duplex>();
  const track = (socket: Duplex): void => {
    open.add(socket);
    socket.on("close", () => open.delete(socket));
  };

  const server = createServer((request, response) => {
    // A request that is not a connect would be read by the door, or sent on in the clear.
    refused.add(request.headers.host ?? request.url ?? "a request with no host");
    response.writeHead(405, { "content-type": "text/plain", connection: "close" });
    response.end("only a request to connect to the model service is passed on\n");
  });

  server.on("connect", (request: IncomingMessage, client: Duplex, head: Buffer) => {
    // Before anything is answered: a session can break off at any moment, a refusal included.
    client.on("error", () => client.destroy());
    track(client);
    const target = targetOf(request);
    if (target === undefined || !options.hosts.includes(target.host) || target.port !== ENCRYPTED_PORT) {
      refused.add(request.url ?? "a request with no host");
      client.end("HTTP/1.1 403 Forbidden\r\nconnection: close\r\n\r\n");
      return;
    }
    const reached = options.route?.(target.host, target.port) ?? target;
    const upstream: Socket = connect(reached.port, reached.host, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    track(upstream);
    upstream.on("error", () => {
      if (client.writable && upstream.connecting) client.end("HTTP/1.1 502 Bad Gateway\r\nconnection: close\r\n\r\n");
      else client.destroy();
    });
    client.on("error", () => upstream.destroy());
  });

  const folder = await mkdtemp(join(options.parent ?? tmpdir(), "duncan-door-"));
  const socket = join(folder, "vendor.sock");
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socket, resolve);
    });
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
  return {
    address: `http://127.0.0.1:${options.port}`,
    door: { name: "vendor", port: options.port, socket },
    refused: () => [...refused],
    close: async () => {
      for (const connection of open) connection.destroy();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      await rm(folder, { recursive: true, force: true });
    },
  };
}
