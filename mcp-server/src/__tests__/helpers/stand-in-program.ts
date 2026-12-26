import { request } from "node:http";

/** A program that runs the host, written from the guide alone: it knows the addresses and the pass, and imports nothing of the host. */

export const ADDRESSES = [
  "GET /host/surface",
  "GET /host/sessions",
  "GET /host/sessions/{id}",
  "GET /host/sessions/{id}/events",
  "GET /host/sessions/{id}/stream",
  "GET /host/waiting",
  "POST /api/session-start",
  "POST /api/session-ask",
  "POST /api/session-send",
  "POST /api/session-take-back",
  "POST /api/session-stop",
  "POST /api/session-go-on",
  "POST /api/session-answer-step",
  "POST /api/session-answer-question",
];

export interface Reply {
  status: number;
  text: string;
}

export interface Asked {
  id?: string;
  query?: Record<string, string>;
  body?: unknown;
  /** Sent in place of the program's own. */
  headers?: Record<string, string>;
}

export interface StreamEvent {
  event: string;
  id?: number;
  data: unknown;
}

const WAIT_MS = 5_000;

export function standInProgram(port: number, pass: string) {
  const headersOf = (asked: Asked, body: string | undefined): Record<string, string> => ({
    ...(asked.headers ?? { authorization: `Bearer ${pass}` }),
    ...(body === undefined ? {} : { "content-type": asked.headers?.["content-type"] ?? "application/json", "content-length": asked.headers?.["content-length"] ?? String(Buffer.byteLength(body)) }),
  });
  const pathOf = (template: string, { id, query }: Asked): string => {
    const search = new URLSearchParams(query).toString();
    return `${template.replace("{id}", id ?? "")}${search === "" ? "" : `?${search}`}`;
  };

  /** One request of an address, given as its method and its path. */
  function ask(address: string, asked: Asked = {}): Promise<Reply> {
    const [method, template] = address.split(" ");
    const body = asked.body === undefined ? undefined : JSON.stringify(asked.body);
    return new Promise((resolve, reject) => {
      const sent = request({ host: "127.0.0.1", port, method, path: pathOf(template, asked), headers: headersOf(asked, body), agent: false }, (response) => {
        let text = "";
        response.on("data", (chunk: Buffer) => (text += chunk.toString()));
        response.on("end", () => resolve({ status: response.statusCode ?? 0, text }));
      });
      sent.setTimeout(WAIT_MS, () => sent.destroy(new Error(`no answer from ${address}`)));
      sent.on("error", reject);
      sent.end(body);
    });
  }

  /** The stream of a session, until an event of each kind wanted has come or the time is up. */
  function follow(asked: Asked, wanted: readonly string[]): Promise<StreamEvent[]> {
    return new Promise((resolve, reject) => {
      const events: StreamEvent[] = [];
      let read = "";
      const sent = request({ host: "127.0.0.1", port, path: pathOf("/host/sessions/{id}/stream", asked), headers: headersOf(asked, undefined), agent: false }, (response) => {
        const end = (): void => {
          clearTimeout(late);
          resolve(events);
          sent.destroy();
        };
        const late = setTimeout(end, WAIT_MS);
        if (response.statusCode !== 200) return end();
        response.on("data", (chunk: Buffer) => {
          const blocks = (read + chunk.toString()).split("\n\n");
          read = blocks.pop() ?? "";
          for (const block of blocks) {
            const field = (name: string): string | undefined => block.split("\n").find((line) => line.startsWith(`${name}: `))?.slice(name.length + 2);
            const event = field("event");
            if (event === undefined) continue;
            const id = field("id");
            events.push({ event, ...(id === undefined ? {} : { id: Number(id) }), data: JSON.parse(field("data") ?? "null") as unknown });
          }
          if (wanted.every((kind) => events.some((found) => found.event === kind))) end();
        });
        response.on("end", end);
      });
      sent.on("error", reject);
      sent.end();
    });
  }

  return { ask, follow };
}
export type StandInProgram = ReturnType<typeof standInProgram>;
