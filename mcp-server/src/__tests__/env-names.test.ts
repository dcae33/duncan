import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EnvNamesRefusal, envNames, hostOf, namesOf } from "../secrets/env-names";

/** Made-up values throughout: none of them may reach an answer, an error or a log. */
const VALUES = ["hunter2-invented", "invented-token-value", "invented-api-key-0123", "quoted invented words", "user-invented:pass-invented"];

const ENV_FILE = [
  "# settings of the shop",
  "",
  "DATABASE_URL=postgres://user-invented:hunter2-invented@db.internal.example:5432/shop",
  "COUCH_ADDRESS=http://127.0.0.1:5984",
  'MAIL_RELAY="smtp://relay.example.com:587"',
  "CACHE=cache.example.org:6379",
  "BIND=10.0.0.7",
  "API_TOKEN=invented-token-value",
  "export SERVICE_KEY=invented-api-key-0123",
  "GREETING='quoted invented words'",
  "PLAIN=1 # a comment, not a value",
  "API_TOKEN=invented-token-value",
  "",
].join("\n");

let base: string;
let codebases: string;
const context = () => ({ codebasesDir: codebases, projectExists: (project: string) => project === "shop" });

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "env-names-"));
  codebases = join(base, "codebases");
  await mkdir(join(codebases, "shop", "api"), { recursive: true });
  await writeFile(join(codebases, "shop", "api", ".env"), ENV_FILE);
});
afterEach(() => rm(base, { recursive: true, force: true }));

const noValue = (text: string): void => {
  for (const value of [...VALUES, "hunter2", "pass-invented"]) expect(text).not.toContain(value);
};

describe("the names of a file", () => {
  it("lists each name once, in the order of the file, and the host of a value that is an address", async () => {
    const answer = await envNames({ project: "shop", file: "api/.env" }, context());
    expect(answer).toEqual({
      project: "shop",
      file: "api/.env",
      names: [
        { name: "DATABASE_URL", host: "db.internal.example" },
        { name: "COUCH_ADDRESS", host: "127.0.0.1" },
        { name: "MAIL_RELAY", host: "relay.example.com" },
        { name: "CACHE", host: "cache.example.org" },
        { name: "BIND", host: "10.0.0.7" },
        { name: "API_TOKEN" },
        { name: "SERVICE_KEY" },
        { name: "GREETING" },
        { name: "PLAIN" },
      ],
    });
  });

  it("never puts a value, a password or a token in the answer", async () => {
    noValue(JSON.stringify(await envNames({ project: "shop", file: "api/.env" }, context())));
  });

  it("writes nothing to the output or the log", async () => {
    const written: string[] = [];
    const spies = [jest.spyOn(process.stdout, "write"), jest.spyOn(process.stderr, "write"), jest.spyOn(console, "log"), jest.spyOn(console, "error"), jest.spyOn(console, "warn")];
    for (const spy of spies) spy.mockImplementation(((...args: unknown[]) => (written.push(args.map(String).join(" ")), true)) as never);
    try {
      await envNames({ project: "shop", file: "api/.env" }, context());
      await envNames({ project: "shop", file: "../../elsewhere" }, context()).catch(() => undefined);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    noValue(written.join("\n"));
  });

  it("reads an example file the same way, and a file given by its absolute path inside the codebase", async () => {
    await writeFile(join(codebases, "shop", ".env.example"), "A=1\nB=https://example.com\n");
    expect((await envNames({ project: "shop", file: ".env.example" }, context())).names).toEqual([{ name: "A" }, { name: "B", host: "example.com" }]);
    expect((await envNames({ project: "shop", file: join(codebases, "shop", ".env.example") }, context())).names).toHaveLength(2);
  });

  it("takes a host only from a value that is an address, and never the credentials of one", () => {
    expect(hostOf("postgres://u:p@host.example:5432/db")).toBe("host.example");
    expect(hostOf("host.example:80")).toBe("host.example");
    expect(hostOf("192.168.1.2")).toBe("192.168.1.2");
    for (const notAddress of ["production", "true", "12:30", "a b c", "user:pass", "", "invented-token-value"]) expect(hostOf(notAddress)).toBeUndefined();
  });
});

describe("what it refuses", () => {
  const refusal = (data: unknown): Promise<string> => envNames(data, context()).then(() => "", (error: Error) => (error instanceof EnvNamesRefusal ? error.message : `not a refusal: ${error.message}`));

  it("a file outside the project's codebase, by a path that climbs, by an absolute one and through a link", async () => {
    await writeFile(join(base, "outside.env"), "SECRET_NAME=hunter2-invented\n");
    await symlink(join(base, "outside.env"), join(codebases, "shop", "linked.env"));
    for (const file of ["../../outside.env", join(base, "outside.env"), "linked.env"]) {
      const message = await refusal({ project: "shop", file });
      expect(message).toContain("is outside the codebase of shop");
      noValue(message);
    }
  });

  it("a file in the codebase of another project", async () => {
    await mkdir(join(codebases, "other"), { recursive: true });
    await writeFile(join(codebases, "other", ".env"), "A=1\n");
    expect(await refusal({ project: "shop", file: "../other/.env" })).toContain("is outside the codebase of shop");
  });

  it("an unknown project, a project with no codebase, a file that does not exist and input of the wrong shape", async () => {
    expect(await refusal({ project: "nobody", file: ".env" })).toContain('Unknown project "nobody"');
    const noCodebase = { codebasesDir: codebases, projectExists: () => true };
    expect(await envNames({ project: "bare", file: ".env" }, noCodebase).catch((error: Error) => error.message)).toContain("has no codebase");
    expect(await refusal({ project: "shop", file: "api/.missing" })).toContain("does not exist");
    expect(await refusal({ project: "shop" })).toContain("Invalid env-names input");
    expect(await refusal({ project: "shop", file: ".env", extra: 1 })).toContain("Invalid env-names input");
  });

  it("a file that does not parse, naming the lines by number and never their text", async () => {
    await writeFile(join(codebases, "shop", "broken.env"), ["OK=1", "this line is not a setting hunter2-invented", "ALSO OK=2", "9BAD=3", "FINE=4"].join("\n"));
    const message = await refusal({ project: "shop", file: "broken.env" });
    expect(message).toBe("The file does not parse as an env file: lines 2, 3, 4 are not a setting, a comment or empty");
    noValue(message);
  });

  it("a file that holds binary data, and a folder", async () => {
    await writeFile(join(codebases, "shop", "binary.env"), Buffer.from([0x41, 0x3d, 0x00, 0x01]));
    expect(await refusal({ project: "shop", file: "binary.env" })).toContain("holds binary data");
    expect(await refusal({ project: "shop", file: "api" })).toContain("cannot be read as a file");
  });

  it("says line in the singular for one line", () => {
    expect(() => namesOf("OK=1\nnot a setting")).toThrow("line 2 is not a setting");
  });
});
