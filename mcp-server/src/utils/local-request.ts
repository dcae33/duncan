import type { IncomingMessage } from "node:http";

/**
 * What a server of this machine alone accepts. Listening on localhost keeps other machines out, but
 * any page open in the same browser can still send it a request, so each is checked for where it
 * comes from: a page of another site, or another name made to lead here.
 */

const isLocalName = (name: string): boolean => name === "localhost" || name === "127.0.0.1" || name === "[::1]" || name.endsWith(".localhost");

/** Whether the request was sent to this machine under a name of its own. */
export function isNamedLocally(request: IncomingMessage): boolean {
  const host = request.headers?.host;
  // A browser always names the host.
  return host === undefined || isLocalName(host.replace(/:\d+$/, "").toLowerCase());
}

/** Why a request that changes something is refused, or null when it may come from this server's own pages or from no page at all. */
export function writeRefusal(request: IncomingMessage): string | null {
  const { origin, host, "sec-fetch-site": site, "content-type": type } = request.headers;
  if (!isNamedLocally(request)) return "this server answers only to this machine's own name";
  if (origin !== undefined && origin !== `http://${host}`) return "a page of another site may not change anything here";
  if (site !== undefined && site !== "same-origin" && site !== "none") return "a page of another site may not change anything here";
  // A page of another site can send only a form's kinds without asking first.
  if (type?.split(";")[0].trim().toLowerCase() !== "application/json") return "send JSON, as application/json";
  return null;
}
