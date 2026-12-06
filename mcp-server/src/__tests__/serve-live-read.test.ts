import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { slugForPath, formatSSE, createBroadcaster, createProjectWatcher } from "../dashboard/watch";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "serve-live-read-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("slugForPath", () => {
  it("extracts the top-level project slug from a changed path", () => {
    expect(slugForPath(root, join(root, "alpha", "state", "meta.yaml"))).toBe("alpha");
    expect(slugForPath(root, join(root, "beta", "project.md"))).toBe("beta");
    expect(slugForPath(root, root)).toBeNull();
    expect(slugForPath(root, join(root, "..", "outside.txt"))).toBeNull();
  });
});

describe("formatSSE", () => {
  it("frames an invalidation as an SSE event", () => {
    expect(formatSSE({ slug: "alpha" })).toBe('event: invalidate\ndata: {"slug":"alpha"}\n\n');
  });
});

describe("createBroadcaster", () => {
  it("writes frames to subscribers and drops closed ones", () => {
    const broadcaster = createBroadcaster();
    const written: string[] = [];
    const fake = new EventEmitter() as EventEmitter & { writeHead: () => void; write: (s: string) => void };
    fake.writeHead = () => {};
    fake.write = (chunk: string) => written.push(chunk);

    broadcaster.subscribe(fake as never);
    expect(broadcaster.size).toBe(1);
    broadcaster.broadcast({ slug: "alpha" });
    expect(written.some((chunk) => chunk.includes('"slug":"alpha"'))).toBe(true);

    fake.emit("close");
    expect(broadcaster.size).toBe(0);
  });
});

describe("createProjectWatcher", () => {
  it("fires a debounced onChange with the affected slug on a file change", async () => {
    await mkdir(join(root, "alpha"), { recursive: true });
    const seen: string[] = [];
    const watcher = createProjectWatcher(root, (slug) => seen.push(slug), { debounceMs: 20 });

    await wait(50); // let the watch settle
    await writeFile(join(root, "alpha", "meta.yaml"), "changed\n", "utf-8");
    await wait(300);
    watcher.close();

    expect(seen.length).toBeGreaterThan(0);
    // Coarse invalidation resolves to the project slug (or "*" if the platform
    // reports the change without a usable filename).
    expect(seen.every((slug) => slug === "alpha" || slug === "*")).toBe(true);
  });

  it("does not throw when the watched directory is absent (degrades to no live updates)", () => {
    const errors: unknown[] = [];
    const watcher = createProjectWatcher(join(root, "missing"), () => {}, { onError: (e) => errors.push(e) });
    expect(() => watcher.close()).not.toThrow();
  });
});
