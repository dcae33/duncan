import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { checkSandbox, type SandboxCheck } from "../../sandbox/bubblewrap";

/**
 * What the tests of the sandbox share: a folder of their own outside /tmp (inside, /tmp is the
 * session's own folder, so a test path under the real one would read as writable), whether this
 * machine can build a sandbox, and a way to run a command inside and read what it printed.
 */

const madeRoots: string[] = [];

export function sandboxTestRoot(name: string): string {
  const root = realpathSync(mkdtempSync(join("/var/tmp", `duncan-${name}-`)));
  madeRoots.push(root);
  return root;
}

// The system never clears this folder, so each test file takes away what it made here.
afterAll(() => {
  for (const root of madeRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

export const machineCheck: SandboxCheck = checkSandbox();

/** A test that needs the real bubblewrap: on a machine that cannot build a sandbox it is skipped, and its name says why. */
export const itInSandbox = (name: string, test: () => unknown, timeout?: number): void => {
  if (machineCheck.available) it(name, test as jest.ProvidesCallback, timeout);
  else it.skip(`${name} (skipped: ${machineCheck.reason})`, test as jest.ProvidesCallback);
};

export interface Ran {
  stdout: string;
  stderr: string;
  status: number | null;
}

export function runSync(argv: string[], environment: Record<string, string>, input?: string): Ran {
  const ran = spawnSync(argv[0], argv.slice(1), { env: environment, encoding: "utf-8", timeout: 20_000, ...(input === undefined ? {} : { input }) });
  return { stdout: ran.stdout, stderr: ran.stderr, status: ran.status };
}

export function runAsync(argv: string[], environment: Record<string, string>): Promise<Ran> {
  return new Promise((resolve) => {
    const child = spawn(argv[0], argv.slice(1), { env: environment });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("close", (status) => resolve({ stdout, stderr, status }));
  });
}
