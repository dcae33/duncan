import { watch, type FSWatcher } from "node:fs";
import { relative, sep } from "node:path";
import type { ServerResponse } from "node:http";

/**
 * Live-read plumbing for the companion server. A debounced recursive
 * watcher over the projects tree turns file changes into coarse per-view
 * invalidation signals, and a broadcaster fans those to every connected browser
 * over server-sent events, so a terminal-side change reaches an open tab with no
 * manual refresh. Coarse in v1: a change under a project invalidates that
 * project's view (and the portfolio); the browser refetches the affected page.
 * Resilient by design — a transient watch error is swallowed, never crashing the
 * stream.
 */

export interface Invalidation {
  /** The project slug whose view changed, or "*" for a portfolio-level change. */
  slug: string;
}

/** Derive the affected project slug from a changed path under the projects root. */
export function slugForPath(projectsRoot: string, changedPath: string): string | null {
  const rel = relative(projectsRoot, changedPath);
  if (rel === "" || rel.startsWith("..")) return null;
  const first = rel.split(sep)[0];
  return first && first !== "." ? first : null;
}

/** Format one SSE message frame. */
export function formatSSE(invalidation: Invalidation): string {
  return `event: invalidate\ndata: ${JSON.stringify(invalidation)}\n\n`;
}

/** A tiny pub/sub over SSE responses: subscribe browsers, broadcast invalidations. */
export function createBroadcaster() {
  const subscribers = new Map<ServerResponse, () => boolean>();
  return {
    subscribe(res: ServerResponse, isAllowed: () => boolean = () => true): void {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
        connection: "keep-alive",
      });
      res.write(": connected\n\n");
      subscribers.set(res, isAllowed);
      res.on("close", () => subscribers.delete(res));
    },
    broadcast(invalidation: Invalidation): void {
      const frame = formatSSE(invalidation);
      for (const [res, isAllowed] of subscribers) {
        try {
          if (isAllowed()) res.write(frame);
          else res.destroy();
        } catch {
          subscribers.delete(res);
        }
      }
    },
    get size(): number {
      return subscribers.size;
    },
  };
}

export interface ProjectWatcher {
  close: () => void;
}

/**
 * Watch the projects tree recursively and call onChange(slug) — debounced — for
 * each change. onChange receives the affected slug (or "*" when the slug can't
 * be resolved). A watch error is reported to onError and swallowed; it never
 * throws. Debouncing collapses editor write-bursts into one invalidation.
 *
 * In workspace mode there is one projects folder per workspace: pass them all and each gets its own
 * watcher, with the slug taken relative to the folder the change came from. A single folder (legacy
 * mode) works as before.
 */
export function createProjectWatcher(
  projectsRoots: string | readonly string[],
  onChange: (slug: string) => void,
  options: { debounceMs?: number; onError?: (error: unknown) => void } = {},
): ProjectWatcher {
  const roots = typeof projectsRoots === "string" ? [projectsRoots] : [...projectsRoots];
  const debounceMs = options.debounceMs ?? 120;
  const pending = new Map<string, NodeJS.Timeout>();
  const watchers: FSWatcher[] = [];

  const fire = (slug: string) => {
    const existing = pending.get(slug);
    if (existing) clearTimeout(existing);
    pending.set(
      slug,
      setTimeout(() => {
        pending.delete(slug);
        try {
          onChange(slug);
        } catch (error) {
          options.onError?.(error);
        }
      }, debounceMs),
    );
  };

  for (const projectsRoot of roots) {
    try {
      const watcher = watch(projectsRoot, { recursive: true }, (_eventType, filename) => {
        if (!filename) {
          fire("*");
          return;
        }
        const slug = slugForPath(projectsRoot, `${projectsRoot}${sep}${filename}`) ?? "*";
        fire(slug);
      });
      watcher.on("error", (error) => options.onError?.(error));
      watchers.push(watcher);
    } catch (error) {
      // A watch that can't start (missing dir, platform limit) degrades to no live
      // updates rather than crashing the server — the pages still render on request.
      options.onError?.(error);
    }
  }

  return {
    close(): void {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
      for (const watcher of watchers) watcher.close();
    },
  };
}
