import { PASS_HEADER } from "../../host/pass";

/** The headers a browser that opened the link sends with a write: the cookie the link set, and the second value its page handed to the host's script. */
export type PassHeaders = { cookie: string } & Record<string, string>;

/** Open the host's link once, as a browser does, and keep both values of the pass; no test builds the pass by hand. */
export async function openLink(link: string): Promise<PassHeaders> {
  const opened = await fetch(link, { redirect: "manual" });
  const page = await opened.text();
  if (opened.status !== 200) throw new Error(`The link answered ${opened.status}: ${page}`);
  const cookie = String(opened.headers.get("set-cookie")).split(";")[0];
  const second = /data-pass="([^"]+)"/.exec(page)?.[1];
  if (second === undefined) throw new Error("The link's page handed no second value to its script.");
  return { cookie, [PASS_HEADER]: second };
}
