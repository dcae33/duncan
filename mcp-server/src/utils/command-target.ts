import { createHash } from "node:crypto";

/** Interpreters whose first argument names the program actually being run. */
const INTERPRETERS = new Set(["node", "npx", "python", "python3", "tsx", "bash", "sh", "bun", "deno"]);

/** Package managers whose `run` subcommand names a script. */
const PACKAGE_RUNNERS = new Set(["npm", "pnpm", "yarn", "bun"]);

/** A word that can be a subcommand: lowercase, as subcommands are, and nothing that looks like data. */
const SUBCOMMAND = /^[a-z][a-z0-9-]*(:[a-z0-9-]+)*$/;

/**
 * What opens a command without being it: a `cd <dir>` hop or a `NAME=value` assignment joined to
 * what follows (by `&&`, `;` or a newline, or for an assignment just a space), and the `(`, `{` or
 * `!` that opens a subshell, a group or a negation. They say where and how a command runs, not what
 * it is. An assignment's value can be a `$(…)` substitution, which may itself contain spaces.
 */
const PREAMBLE = [
  /^cd\s+("[^"]*"|'[^']*'|\S+)[ \t]*(&&|;|\n)\s*/,
  /^[A-Za-z_][A-Za-z0-9_]*=("[^"]*"|'[^']*'|\$\([^)]*\)|[^\s;&|()]*)([ \t]*(&&|;|\n)\s*|\s+)/,
  /^[({!]\s*/,
];

function stripPreamble(command: string): string {
  let rest = command.trim();
  for (;;) {
    const hop = PREAMBLE.map((pattern) => rest.match(pattern)).find((match) => match !== null);
    if (!hop) return rest;
    rest = rest.slice(hop[0].length);
  }
}

/**
 * The command's first segment: everything before the first unquoted `;`, `&`, `|`, `)` or newline.
 * The head is read from this alone, so `pwd; npx jest` is `pwd` rather than nothing, and a word
 * after the separator is never mistaken for a subcommand.
 */
function firstSegment(command: string): string {
  let quote: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const char = command[i];
    if (quote !== null) {
      if (char === "\\" && quote === '"') i++;
      else if (char === quote) quote = null;
    } else if (char === '"' || char === "'") quote = char;
    else if (";&|)\n".includes(char)) return command.slice(0, i);
  }
  return command;
}

/**
 * The stored form of a shell command: its head — the program plus its first subcommand, with an
 * interpreter's script counted as part of the program, so a workflow CLI call keeps its command
 * name — and a hash of the full text. The full text is never returned.
 *
 * The head stops at the first token that could carry data: a quoted string, a shell operator, an
 * assignment, anything not shaped like a subcommand. Losing a subcommand to that rule costs a
 * little precision; keeping a credential would cost far more.
 */
export function commandTarget(command: string): { head: string; hash: string } {
  const hash = createHash("sha256").update(command).digest("hex").slice(0, 16);
  const tokens = firstSegment(stripPreamble(command)).split(/\s+/).filter(Boolean);
  const head: string[] = [];

  const program = tokens.shift();
  if (program === undefined || !/^[\w./-]+$/.test(program)) return { head: "", hash };
  head.push(program);

  const nextPositional = (): string | undefined => {
    while (tokens.length > 0 && tokens[0].startsWith("-") && /^[\w-]+$/.test(tokens[0])) tokens.shift();
    return tokens.shift();
  };

  if (INTERPRETERS.has(program.split("/").pop() ?? program)) {
    const script = nextPositional();
    if (script === undefined || !/^[\w./@-]+$/.test(script)) return { head: head.join(" "), hash };
    head.push(script);
  }

  const subcommand = nextPositional();
  if (subcommand !== undefined && SUBCOMMAND.test(subcommand)) {
    head.push(subcommand);
    // `npm run` says nothing until its script is named, and a script name is shaped like a subcommand.
    if (subcommand === "run" && PACKAGE_RUNNERS.has(program)) {
      const script = nextPositional();
      if (script !== undefined && SUBCOMMAND.test(script)) head.push(script);
    }
  }
  return { head: head.join(" "), hash };
}
