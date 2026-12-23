import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";

/**
 * Decode a body far enough to inject into it, or refuse.
 *
 * `null` means "this response cannot be injected into safely" and is the caller's cue to forward the
 * original bytes unchanged. Refusing is the right failure: an unknown encoding passed through is an
 * app that works without an overlay, while an unknown encoding guessed at is an app that is broken.
 */
export function decodeForInjection(body: Buffer, contentEncoding: string | string[] | undefined): string | null {
  const declared = Array.isArray(contentEncoding) ? contentEncoding.join(",") : contentEncoding ?? "";
  const encoding = declared.trim().toLowerCase();

  try {
    if (encoding === "" || encoding === "identity") return body.toString("utf-8");
    if (encoding === "gzip" || encoding === "x-gzip") return gunzipSync(body).toString("utf-8");
    if (encoding === "deflate") return inflateSync(body).toString("utf-8");
    if (encoding === "br") return brotliDecompressSync(body).toString("utf-8");
  } catch {
    // A body that claims an encoding and is not in it is the upstream's problem, not ours to repair.
    return null;
  }
  return null;
}
