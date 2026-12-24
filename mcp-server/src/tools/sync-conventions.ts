import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { currentInstance, readMarkdown, projectPath, projectWorkspace, codebasePath, fileExists } from "../utils/files.js";
import { ToolError, ErrorCode, formatToolError, formatToolSuccess } from "../utils/errors.js";
import { projectNotFound } from "../workspaces/resolve.js";

// ---------------------------------------------------------------------------
// Convention extraction helper (exported for testing)
// ---------------------------------------------------------------------------

export function extractConventions(markdown: string): string {
  const sections = markdown.split(/^## /m);
  for (const section of sections) {
    if (section.startsWith("Conventions")) {
      return section.replace(/^Conventions\s*\n/, "").trim();
    }
  }
  return "";
}

// ---------------------------------------------------------------------------
// Config files to scan
// ---------------------------------------------------------------------------

const CONFIG_SCAN_PATTERNS = [
  "angular.json",
  "nest-cli.json",
  ".eslintrc.json",
  ".eslintrc.js",
  ".eslintrc.yaml",
  ".eslintrc.yml",
  "eslint.config.js",
  "eslint.config.mjs",
  "jest.config.ts",
  "jest.config.js",
  "tailwind.config.js",
  "tailwind.config.ts",
  "vite.config.ts",
  "vite.config.js",
  "webpack.config.js",
  "webpack.config.ts",
  "nx.json",
  ".prettierrc",
  ".prettierrc.json",
];

// ---------------------------------------------------------------------------
// Subproject scanning
// ---------------------------------------------------------------------------

interface SubprojectFingerprint {
  stack: Record<string, unknown> | string | null;
  typescript: Record<string, unknown> | string | null;
  configs: string[];
}

async function scanDirectory(dir: string): Promise<SubprojectFingerprint> {
  // package.json
  let stack: Record<string, unknown> | string | null = null;
  const pkgPath = join(dir, "package.json");
  if (await fileExists(pkgPath)) {
    try {
      const raw = await readMarkdown(pkgPath);
      const parsed = JSON.parse(raw);
      stack = {
        dependencies: parsed.dependencies ?? {},
        devDependencies: parsed.devDependencies ?? {},
        scripts: parsed.scripts ?? {},
      };
    } catch {
      stack = await readMarkdown(pkgPath);
    }
  }

  // tsconfig.json
  let typescript: Record<string, unknown> | string | null = null;
  const tscPath = join(dir, "tsconfig.json");
  if (await fileExists(tscPath)) {
    try {
      const raw = await readMarkdown(tscPath);
      const parsed = JSON.parse(raw);
      typescript = {
        compilerOptions: parsed.compilerOptions ?? {},
      };
    } catch {
      typescript = await readMarkdown(tscPath);
    }
  }

  // Config files
  const configs: string[] = [];
  for (const pattern of CONFIG_SCAN_PATTERNS) {
    if (await fileExists(join(dir, pattern))) {
      configs.push(pattern);
    }
  }

  return { stack, typescript, configs };
}

// ---------------------------------------------------------------------------
// The answer, shared by the tool and the sync-conv command
// ---------------------------------------------------------------------------

/** The data a convention review reads for a project, or a ToolError when the project or its codebase is missing. */
export async function gatherConventionData(asked: string) {
  const project = projectWorkspace(asked)?.project ?? asked;
  const projectMdPath = projectPath(project, "project.md");
  if (!(await fileExists(projectMdPath))) {
    throw new ToolError({
      code: ErrorCode.NOT_FOUND,
      message: projectNotFound(project, currentInstance().workspaces),
      suggestion: "Run the workspaces command to see the mounted workspaces and where to look, or init to create the project.",
    });
  }

  const projectMd = await readMarkdown(projectMdPath);
  const currentConventions = extractConventions(projectMd);

  const cbRoot = codebasePath(project);
  if (!(await fileExists(cbRoot))) {
    throw new ToolError({
      code: ErrorCode.NOT_FOUND,
      message: `Codebase directory not found for "${project}".`,
      suggestion: `Clone the repository into codebases/${project}/ before syncing conventions.`,
    });
  }

  let folderStructure: string[] = [];
  try {
    const entries = await readdir(cbRoot, { withFileTypes: true });
    folderStructure = entries
      .filter(e => e.isDirectory() && !e.name.startsWith("."))
      .map(e => e.name)
      .sort();
  } catch {
    // readdir failed
  }

  const rootFingerprint = await scanDirectory(cbRoot);

  // Multi-repo projects keep several sub-repos under one project
  const subprojects: Record<string, SubprojectFingerprint> = {};
  for (const dir of folderStructure) {
    const fp = await scanDirectory(join(cbRoot, dir));
    if (fp.stack || fp.typescript || fp.configs.length > 0) {
      subprojects[dir] = fp;
    }
  }

  return formatToolSuccess({
    project,
    currentConventions,
    codebaseFingerprint: {
      root: rootFingerprint,
      subprojects,
      folderStructure,
    },
  });
}

/** A failure of the answer as the error every surface reports: the answer's own refusals stay, anything else is a validation error. */
export function asConventionError(err: unknown): ToolError {
  return err instanceof ToolError
    ? err
    : new ToolError({
        code: ErrorCode.VALIDATION_ERROR,
        message: err instanceof Error ? err.message : String(err),
        suggestion: "Check that the project name is correct and codebase is cloned.",
      });
}

// ---------------------------------------------------------------------------
// Tool registration
// ---------------------------------------------------------------------------

export function registerSyncConventionsTool(server: McpServer): void {
  server.tool(
    "sync_conventions",
    "Gather codebase data for convention review",
    {
      project: z.string().describe("Project name (kebab-case)"),
    },
    async (args) => {
      try {
        const answer = await gatherConventionData(args.project);
        return {
          content: [{ type: "text" as const, text: JSON.stringify(answer, null, 2) }],
        };
      } catch (err) {
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(formatToolError(asConventionError(err)), null, 2),
            },
          ],
        };
      }
    }
  );
}
