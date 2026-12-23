# MCP Server Architecture — How It All Works

This guide explains the Duncan MCP server from the ground up: protocols, libraries, patterns, and how every layer connects.

> **Heads up — example tools have moved.** This guide uses `create_spec`, `list_projects`, etc. as walk-through examples for the JSON-RPC + Zod machinery. In current `main`, only **`get_next_tasks`** and **`sync_conventions`** are registered as MCP tools — the others are now CLI commands (`create-spec`, `create-plan`, `claim-task`, ...). The transport, validation, and tool-call mechanics described here are unchanged; the same Zod schemas now run over a CLI argv path instead of MCP stdio for those operations. Treat the examples as pedagogical. The current authoritative tool/command list is in [`../../mcp-server/TOOLS.md`](../../mcp-server/TOOLS.md).

Which folder of the source is in which layer, and what it may import, is in [`layers.md`](layers.md).

---

## Table of Contents

1. [JSON-RPC Protocol](#1-json-rpc-protocol)
2. [What is Zod](#2-what-is-zod)
3. [Schema File Organization](#3-schema-file-organization)
4. [How an LLM Calls an MCP Tool](#4-how-an-llm-calls-an-mcp-tool)
5. [How Zod Enforces Schemas](#5-how-zod-enforces-schemas)
6. [How Templates Work](#6-how-templates-work)
7. [Full Flow Example](#7-full-flow-example-create_spec)

---

## 1. JSON-RPC Protocol

JSON-RPC is a lightweight remote procedure call protocol encoded in JSON. It's how the AI client (Claude Code) and the MCP server talk to each other.

### The format

Every message is a JSON object with a fixed structure:

**Request** (client → server):
```json
{
  "jsonrpc": "2.0",
  "method": "tools/call",
  "params": {
    "name": "list_projects",
    "arguments": {}
  },
  "id": 1
}
```

**Response** (server → client):
```json
{
  "jsonrpc": "2.0",
  "result": {
    "content": [{"type": "text", "text": "{\"success\": true, ...}"}]
  },
  "id": 1
}
```

The `id` field links a response to its request. The `method` field tells the server what operation to perform.

### How MCP uses JSON-RPC

MCP (Model Context Protocol) is built on top of JSON-RPC. It defines specific methods:

| Method | Purpose |
|--------|---------|
| `initialize` | Client introduces itself, server responds with capabilities |
| `notifications/initialized` | Client confirms handshake complete |
| `tools/list` | Client asks "what tools do you have?" |
| `tools/call` | Client says "run this tool with these arguments" |

### Transport: stdio

Our server uses **stdio transport** — not HTTP. This means:

- Claude Code launches the server as a child process (`node dist/index.js`)
- It pipes JSON-RPC messages to the server's **stdin**
- The server writes responses to **stdout**
- **stderr** is for debug logs (that's why `console.error` is used for "server running")

This is why the server has no port, no URL, and doesn't "stay on" — it lives and dies with the AI client session.

```
┌─────────────┐    stdin (JSON-RPC)     ┌─────────────┐
│             │ ──────────────────────> │             │
│ Claude Code │                         │  MCP Server │
│  (client)   │ <────────────────────── │  (process)  │
│             │    stdout (JSON-RPC)    │             │
└─────────────┘                         └─────────────┘
                  stderr (debug logs) ──> terminal
```

**In `index.ts`:**
```typescript
// Line 30: StdioServerTransport reads from stdin, writes to stdout
const transport = new StdioServerTransport();

// Line 31: Connect the server to the transport — starts the message loop
await server.connect(transport);
```

---

## 2. What is Zod

Zod is a TypeScript schema declaration and validation library. Think of it as a way to define "what shape should this data have?" and then check if actual data matches that shape.

### Why not just TypeScript types?

TypeScript types disappear at runtime. They only exist during compilation:

```typescript
// This type is GONE after compilation — it's just documentation
interface Spec {
  objective: string;
  requirements: { id: string; name: string }[];
}

// At runtime, anything could be in `data` — TypeScript can't help you
function processSpec(data: Spec) {
  // data.objective could be undefined, a number, anything
  // TypeScript said it was fine, but the actual JSON might not be
}
```

Zod schemas exist at runtime AND compile time:

```typescript
import { z } from "zod";

// This schema exists at runtime — it's actual code that runs
const specSchema = z.object({
  objective: z.string().min(1),
  requirements: z.array(z.object({
    id: z.string().regex(/^FR-\d{3}$/),
    name: z.string().min(1),
  })).min(1),
});

// Now you can actually CHECK if data matches
const result = specSchema.safeParse(data);
if (!result.success) {
  // result.error tells you EXACTLY what's wrong
  // e.g., "requirements.0.id: Must match FR-XXX pattern"
}
```

### Key Zod concepts used in our server

| Method | What it does | Our usage |
|--------|-------------|-----------|
| `z.string()` | Must be a string | Field type checking |
| `.min(1)` | String must not be empty | No empty names/descriptions |
| `.regex(/pattern/)` | String must match pattern | FR-XXX IDs, P1.1 task IDs |
| `z.array(schema)` | Must be an array of items matching schema | Lists of requirements, tasks |
| `z.object({...})` | Must be an object with these fields | Spec structure, task structure |
| `.optional()` | Field can be missing | openQuestions in specs |
| `.nullable()` | Field can be null | assignee in tasks |
| `.default(value)` | Use this if field is missing | assignee defaults to null |
| `.describe("text")` | Documentation for the field | Shows up in AI tool descriptions |
| `.safeParse(data)` | Validate without throwing | All our validate* functions |

---

## 3. Schema File Organization

### Current state

The schemas of specs, plans and state are in one file: `mcp-server/src/validation/schemas.ts`, about 400 lines. The other files of that folder hold checks that go beyond a schema.

### Why it's in one file (for now)

This is a valid concern. The current approach has trade-offs:

**Pros of single file:**
- All schemas are visible together — easy to see cross-references (e.g., `frIdPattern` is used in both spec and plan schemas)
- Shared patterns (like `frIdPattern = /^FR-\d{3}$/`) are defined once
- One file of about 400 lines is still navigable

**Cons (your concern):**
- As schemas grow, it becomes harder to find what you're looking for
- Multiple people editing the same file creates merge conflicts
- Conceptually different schemas are mixed together

### Recommended split (for when it grows)

This is NOT a counter-pattern to split. Here's how you'd do it:

```
validation/
  index.ts              # barrel exports
  shared.ts             # frIdPattern, shared types, collectZodErrors()
  spec-schema.ts        # specSchema, validateSpec()
  plan-schema.ts        # planSchema, validatePlan(), validatePlanCrossRefs()
  state-schema.ts       # metaStateSchema, milestoneStateSchema, validate*()
  legacy-gate.ts        # (already separate — this was the right instinct)
```

Each file imports `frIdPattern` from `shared.ts`. The barrel `index.ts` re-exports everything. The consuming code doesn't change — it still does `import { validateSpec } from "../validation/index.js"`.

This split makes sense when multiple schemas need independent iteration.

---

## 4. How an LLM Calls an MCP Tool

This is the most important section. Let's trace the full path from you typing a message to the tool executing.

### Step 1: Session starts — tool discovery

When Claude Code starts, it launches the MCP server subprocess and performs the handshake:

```
Client → Server:  {"method": "initialize", "params": {...}, "id": 1}
Server → Client:  {"result": {"capabilities": {"tools": {"listChanged": true}}, "serverInfo": {"name": "duncan"}}, "id": 1}
Client → Server:  {"method": "notifications/initialized"}
Client → Server:  {"method": "tools/list", "id": 2}
Server → Client:  {"result": {"tools": [
  {"name": "create_spec", "description": "Create a new spec file...", "inputSchema": {...}},
  {"name": "list_projects", "description": "List all projects...", "inputSchema": {...}},
  ...
]}, "id": 2}
```

At this point, Claude Code knows all 11 tools and their input schemas. These show up in the AI's context as available tools (just like Read, Write, Bash, etc.).

### Step 2: You say something

```
You: "create a spec for my-app about user authentication"
```

### Step 3: The LLM decides to use a tool

The LLM sees `create_spec` in its tool list with the input schema. It knows it needs to gather requirements from you first (the schema says requirements are required). So the LLM:

1. Has a Q&A conversation with you to gather objective, actors, FRs, etc.
2. Once it has all the info, it constructs a tool call:

```json
{
  "name": "create_spec",
  "arguments": {
    "project": "my-app",
    "name": "user-auth",
    "objective": "Enable secure authentication for company portal users",
    "actors": [{"name": "Company user", "description": "Authenticates to access portal"}],
    "requirements": [
      {"id": "FR-001", "name": "Login", "description": "Users can log in with email and password", "acceptance": "POST /auth/login returns JWT token"}
    ],
    "constraints": ["Must use bcrypt for password hashing"],
    "interfaces": {"provides": "JWT authentication endpoint", "consumes": "CouchDB user store"}
  }
}
```

### Step 4: Claude Code sends it to the MCP server

Claude Code takes the LLM's tool call and wraps it in JSON-RPC:

```json
{
  "jsonrpc": "2.0",
  "method": "tools/call",
  "params": {
    "name": "create_spec",
    "arguments": { ... the arguments above ... }
  },
  "id": 42
}
```

This is piped to the server's stdin.

### Step 5: The MCP SDK routes it

The `@modelcontextprotocol/sdk` library inside our server:
1. Parses the JSON-RPC message
2. Looks up "create_spec" in its registered tools
3. Validates the arguments against the **Zod schema we defined in the tool registration** (this is the first validation layer — see next section)
4. If valid, calls our handler function with the parsed arguments

This is where the magic happens. In `create-spec.ts`:

```typescript
server.tool(
  "create_spec",                              // tool name
  "Create a new spec file for a project...",  // description (shown to LLM)
  {                                           // INPUT SCHEMA — Zod definitions
    project: z.string().describe("Project name"),
    name: z.string().regex(KEBAB_CASE),
    objective: z.string().min(1),
    // ... more fields
  },
  async (args) => {                           // HANDLER — runs when called
    // args is already typed and validated by Zod
    // args.project is guaranteed to be a string
    // args.name is guaranteed to be kebab-case
    // ... your logic here
  }
);
```

The Zod schema in `server.tool()` serves **two purposes**:
1. **At discovery time**: The SDK converts it to JSON Schema and sends it to the AI client. This is how the LLM knows what fields to provide.
2. **At call time**: The SDK runs `schema.safeParse(arguments)` before calling your handler. If the arguments don't match, the tool call fails before your code even runs.

### Step 6: Our handler runs

The handler in `create-spec.ts` receives pre-validated arguments and:
1. Checks the project exists (filesystem check)
2. Runs our **custom** validation (the `validateSpec()` from schemas.ts — FR sequence check, etc.)
3. Renders the spec markdown
4. Writes the file
5. Returns a result

### Step 7: Response goes back

```json
{
  "jsonrpc": "2.0",
  "result": {
    "content": [{
      "type": "text",
      "text": "{\"success\": true, \"path\": \"/home/.../specs/user-auth.md\", \"summary\": \"Created spec with 1 requirements\"}"
    }]
  },
  "id": 42
}
```

### Step 8: The LLM reads the result

The LLM sees the tool result and tells you: "I created the spec at specs/user-auth.md with 1 requirement."

### The two validation layers

```
LLM constructs arguments
  ↓
┌─────────────────────────────────────────┐
│ Layer 1: SDK Zod validation             │
│ (automatic, from server.tool() schema)  │
│                                         │
│ Checks: types correct? required fields  │
│ present? regex patterns match?          │
│                                         │
│ If fail: tool call rejected before      │
│ handler runs. LLM gets error.           │
└─────────────────────────────────────────┘
  ↓ (only if Layer 1 passes)
┌─────────────────────────────────────────┐
│ Layer 2: Our custom validation          │
│ (in handler, using validateSpec() etc.) │
│                                         │
│ Checks: FR IDs sequential? project      │
│ exists? spec doesn't already exist?     │
│ no parallel file conflicts?             │
│                                         │
│ If fail: handler returns structured     │
│ ToolError with suggestion.              │
└─────────────────────────────────────────┘
  ↓ (only if both pass)
  File is written
```

---

## 5. How Zod Enforces Schemas

Zod enforcement happens through a method called `.safeParse()` (or `.parse()` which throws).

### What safeParse does internally

```typescript
const schema = z.object({
  id: z.string().regex(/^FR-\d{3}$/),
  name: z.string().min(1),
  acceptance: z.string().min(1),
});

const result = schema.safeParse({
  id: "FR-001",
  name: "Login",
  acceptance: ""  // EMPTY — violates .min(1)
});
```

Zod walks the schema tree and checks each field:
1. Is `id` a string? Yes. Does it match `/^FR-\d{3}$/`? Yes. Pass.
2. Is `name` a string? Yes. Is length >= 1? Yes. Pass.
3. Is `acceptance` a string? Yes. Is length >= 1? **No. Fail.**

The result object:
```typescript
result.success  // false
result.error.issues  // [{
//   path: ["acceptance"],
//   message: "String must contain at least 1 character(s)",
//   code: "too_small"
// }]
```

### How our validateSpec uses it

In `schemas.ts`:

```typescript
export function validateSpec(data: unknown): ValidationResult {
  // Step 1: Structural validation — does the shape match?
  const result = specSchema.safeParse(data);
  const errors = collectZodErrors(result);

  // Step 2: Business logic — things Zod can't express declaratively
  if (result.success) {
    errors.push(...validateFrSequence(result.data.requirements));
  }

  return { valid: errors.length === 0, errors };
}
```

The `collectZodErrors` helper (line 166-172 of schemas.ts) converts Zod's error format into human-readable strings:

```typescript
function collectZodErrors(result) {
  if (result.success || !result.error) return [];
  return result.error.issues.map((issue) => {
    const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
    return `${path}${issue.message}`;
  });
}
```

So `requirements.0.acceptance: String must contain at least 1 character(s)` — tells you exactly which field in which array element failed.

### The two levels of checking

Zod handles **structural** rules (type, format, non-empty, pattern):
- "Is this a string?" → `z.string()`
- "Does it match FR-XXX?" → `.regex(/^FR-\d{3}$/)`
- "Is there at least one requirement?" → `z.array(...).min(1)`

Our custom functions handle **relational** rules (things involving multiple fields):
- "Are FR IDs sequential?" → `validateFrSequence()` — needs to see ALL requirements
- "Do blockedBy references point to real tasks?" → `validatePlanCrossRefs()` — needs to see ALL tasks
- "Do parallel tasks share files?" → also in `validatePlanCrossRefs()` — needs to compare task pairs

Zod can't express "field A in item 3 must reference a valid value from field B across all items" — that's why we have the custom layer on top.

---

## 6. How Templates Work

Templates are pure functions that take structured data and return a markdown string. They replace the old pattern where the AI read a markdown template and tried to reproduce it.

### The pattern

Every template follows the same structure:

```typescript
export function renderSpec(data: SpecData): string {
  const lines: string[] = [];

  // Build the document line by line
  lines.push(`# ${data.name}`);
  lines.push("");
  lines.push(`**Status**: ${data.status ?? "draft"}`);
  // ... more lines

  return lines.join("\n");
}
```

It's a string builder. No template engine library, no placeholders, no parsing. Just array of strings joined with newlines.

### Why this matters

In the old prompt-based flow:
```
1. AI reads create-spec.md template section
2. AI holds template in memory (~200 tokens)
3. AI generates markdown trying to match the template
4. AI might forget a section, change heading levels, or deviate from format
5. Each AI model (Claude, Gemini, GPT) might format slightly differently
```

In the MCP flow:
```
1. AI calls create_spec({...structured data...})
2. renderSpec() builds the markdown deterministically
3. Output is identical every time, regardless of which AI model called it
```

### How templates connect to tools

In `create-spec.ts`, the template is used at line 127:

```typescript
// AI gathered this data through conversation
const specData: SpecData = {
  name: args.name,
  objective: args.objective,
  actors: args.actors,
  requirements: args.requirements,
  constraints: args.constraints,
  interfaces: args.interfaces,
  openQuestions: args.openQuestions ?? [],
};

// Template renders it deterministically
const markdown = renderSpec(specData);

// File utils write it atomically
await writeMarkdown(specPath, markdown);
```

The AI's job was getting the **content** right (good objective text, clear acceptance criteria). The template's job is getting the **format** right (heading levels, section order, FR numbering display). These concerns are separated.

### Template files we have

| File | Function | Used by |
|------|----------|---------|
| `templates/spec.ts` | `renderSpec(SpecData)` | `create-spec.ts` tool |
| `templates/plan.ts` | `renderPlan(PlanData)` | `create-plan.ts` tool |
| `templates/project.ts` | `renderProjectMd(ProjectData)` + `getProjectStructure(name)` | `init-project.ts` tool |

---

## 7. Full Flow Example: create_spec

Let's trace a complete `create_spec` call through every layer of the system, from your keyboard to the file on disk.

### Scenario

You type: "create a spec for my-app about facility batch uploads"

### Phase A: Conversation (AI does the creative work)

The AI sees `create_spec` in its available tools and knows the required fields from the Zod schema descriptions. It has a conversation with you:

```
AI:  "What feature are you specifying?"
You: "Batch upload of facility reports via CSV"
AI:  "Who are the actors?"
You: "Company users upload, gateway admins review"
AI:  "What are the functional requirements?"
You: "Upload CSV, validate rows, create submissions per row, show progress"
... etc.
```

None of this touches the MCP server. It's pure LLM conversation.

### Phase B: Tool Call Construction (AI builds the arguments)

The AI constructs the tool call from the conversation:

```json
{
  "project": "my-app",
  "name": "facility-batch-upload",
  "objective": "Enable company users to upload facility reports in bulk via CSV file, with row-level validation and per-row submission creation.",
  "actors": [
    {"name": "Company user", "description": "Uploads CSV files containing facility report data"},
    {"name": "Gateway admin", "description": "Reviews batch submission results"}
  ],
  "requirements": [
    {
      "id": "FR-001",
      "name": "CSV Upload Endpoint",
      "description": "System accepts CSV file upload with facility report data via POST endpoint",
      "acceptance": "POST /submissions/facility-report/batch returns 202 with batch ID"
    },
    {
      "id": "FR-002",
      "name": "Row Validation",
      "description": "Each CSV row is validated against the facility report schema before submission",
      "acceptance": "Invalid rows are collected with error details; valid rows proceed to submission"
    },
    {
      "id": "FR-003",
      "name": "Per-Row Submission",
      "description": "Each valid CSV row creates an individual facility report submission",
      "acceptance": "GET /submissions/facility-report?batchId={id} returns all submissions from the batch"
    },
    {
      "id": "FR-004",
      "name": "Progress Reporting",
      "description": "Upload progress is reported as rows are processed",
      "acceptance": "GET /submissions/facility-report/batch/{id}/status returns processed/total/failed counts"
    }
  ],
  "constraints": [
    "CSV files must be under 10MB",
    "Maximum 1000 rows per upload",
    "Must reuse existing VcSubmissionValidationService for per-row validation"
  ],
  "interfaces": {
    "provides": "Batch upload REST endpoints, batch status tracking",
    "consumes": "Existing VcSubmissionValidationService, MongoDB my_app_submissions"
  },
  "openQuestions": [
    "Should failed rows block the entire batch or allow partial success?"
  ]
}
```

### Phase C: Transport (Claude Code → MCP Server)

Claude Code wraps this in JSON-RPC and pipes it to the server's stdin:

```json
{"jsonrpc":"2.0","method":"tools/call","params":{"name":"create_spec","arguments":{...above...}},"id":42}
```

The `@modelcontextprotocol/sdk` inside our server:
1. Reads this from stdin via `StdioServerTransport`
2. Parses the JSON
3. Finds the "create_spec" tool registration
4. Extracts the `arguments` object

### Phase D: Layer 1 Validation (SDK + Zod input schema)

The SDK runs the Zod schema we defined in `server.tool()`:

```typescript
// From create-spec.ts, lines 26-82
{
  project: z.string(),                           // ✅ "my-app" is a string
  name: z.string().regex(KEBAB_CASE),            // ✅ "facility-batch-upload" matches /^[a-z0-9]+(-[a-z0-9]+)*$/
  objective: z.string().min(1),                  // ✅ non-empty string
  actors: z.array(z.object({                     // ✅ array of 2 valid objects
    name: z.string().min(1),
    description: z.string().min(1),
  })).min(1),
  requirements: z.array(z.object({               // ✅ array of 4 valid objects
    id: z.string().regex(/^FR-\d{3}$/),          // ✅ "FR-001", "FR-002", etc.
    name: z.string().min(1),
    description: z.string().min(1),
    acceptance: z.string().min(1),               // ✅ all non-empty
  })).min(1),
  constraints: z.array(z.string().min(1)).min(1),// ✅ 3 non-empty strings
  interfaces: z.object({
    provides: z.string(),                        // ✅ string
    consumes: z.string(),                        // ✅ string
  }),
  openQuestions: z.array(z.string()).optional(),  // ✅ present with 1 string
}
```

All fields pass. The SDK calls our handler with typed `args`.

**What if this failed?** Say the AI sent `"id": "REQ-1"` instead of `"FR-001"`:
- Zod would reject it: `requirements.0.id: Must match FR-XXX pattern (e.g. FR-001)`
- The SDK would return an error to Claude Code
- The LLM would see the error and fix the ID format
- You'd never know this happened — it's automatic retry

### Phase E: Handler Execution (our code in create-spec.ts)

Now our handler runs at line 83:

```typescript
async (args) => {
```

**Step 1 — Project exists?** (lines 86-93)
```typescript
const projectMdPath = projectPath(args.project, "project.md");
// Resolves to: /path/to/your/repo/workspaces/main/projects/my-app/project.md
if (!(await fileExists(projectMdPath))) {
  throw new ToolError({
    code: ErrorCode.NOT_FOUND,
    message: `Project "my-app" not found`,
    suggestion: `Run list_projects to see available projects`,
  });
}
// File exists → continue
```

**Step 2 — Custom validation** (lines 96-115)
```typescript
const specInput = { objective, actors, requirements, constraints, interfaces, openQuestions };
const validation = validateSpec(specInput);
```

Inside `validateSpec()` (schemas.ts):
1. `specSchema.safeParse(specInput)` — structural check (already passed in Layer 1, but we double-check with our full schema)
2. `validateFrSequence(requirements)` — are IDs sequential?
   - FR-001 at index 0: expected FR-001 ✅
   - FR-002 at index 1: expected FR-002 ✅
   - FR-003 at index 2: expected FR-003 ✅
   - FR-004 at index 3: expected FR-004 ✅

Validation passes.

**Step 3 — Render template** (lines 118-128)
```typescript
const specData: SpecData = { name: args.name, ...specInput };
const markdown = renderSpec(specData);
```

`renderSpec()` (templates/spec.ts) builds the markdown line by line:
```markdown
# facility-batch-upload

**Status**: draft
**Created**: 2026-04-02
**Plans**: (populated when plans are created)

## Objective
Enable company users to upload facility reports in bulk via CSV file...

## Actors
- **Company user**: Uploads CSV files containing facility report data
- **Gateway admin**: Reviews batch submission results

## Functional Requirements

### FR-001: CSV Upload Endpoint
System accepts CSV file upload with facility report data via POST endpoint
**Acceptance**: POST /submissions/facility-report/batch returns 202 with batch ID

### FR-002: Row Validation
...

## Constraints
- CSV files must be under 10MB
- Maximum 1000 rows per upload
- Must reuse existing VcSubmissionValidationService for per-row validation

## Interface Contracts
**Provides**: Batch upload REST endpoints, batch status tracking
**Consumes**: Existing VcSubmissionValidationService, MongoDB my_app_submissions

## Open Questions
- [NEEDS CLARIFICATION] Should failed rows block the entire batch or allow partial success?
```

This output is identical every time for the same input. No AI involved in formatting.

**Step 4 — Check for duplicates** (lines 133-139)
```typescript
const specPath = projectPath(args.project, "specs", `${args.name}.md`);
// Resolves to: .../workspaces/main/projects/my-app/specs/facility-batch-upload.md
if (await fileExists(specPath)) {
  throw new ToolError({
    code: ErrorCode.ALREADY_EXISTS,
    message: `Spec file already exists: ${specPath}`,
    suggestion: `Choose a different name or delete the existing spec first.`,
  });
}
```

File doesn't exist → continue.

**Step 5 — Atomic write** (lines 141-142)
```typescript
await ensureDir(dirname(specPath));  // makes sure specs/ directory exists
await writeMarkdown(specPath, markdown);
```

`writeMarkdown()` (utils/files.ts):
```typescript
// Write to temporary file first
await writeFile("...specs/facility-batch-upload.md.tmp", content, "utf-8");
// Atomic rename — either old file or new file, never corrupted
await rename("...facility-batch-upload.md.tmp", "...facility-batch-upload.md");
```

**Step 6 — Return success** (lines 144-154)
```typescript
const result = formatToolSuccess({
  path: specPath,
  summary: `Created spec "facility-batch-upload" with 4 requirements for project "my-app".`,
});
return {
  content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
};
```

### Phase F: Response Transport (MCP Server → Claude Code → LLM)

The server writes to stdout:
```json
{
  "jsonrpc": "2.0",
  "result": {
    "content": [{
      "type": "text",
      "text": "{\"success\": true, \"path\": \"/home/.../specs/facility-batch-upload.md\", \"summary\": \"Created spec \\\"facility-batch-upload\\\" with 4 requirements for project \\\"my-app\\\".\"}"
    }]
  },
  "id": 42
}
```

Claude Code reads this, extracts the content, and passes it to the LLM as a tool result.

### Phase G: LLM Reports Back

The LLM sees `{success: true, path: "...", summary: "..."}` and tells you:

> "I created the spec at `workspaces/main/projects/my-app/specs/facility-batch-upload.md` with 4 functional requirements. Want to review it or proceed to create a plan?"

### What the old flow looked like for comparison

```
1. You: "create a spec for my-app about batch uploads"
2. AI reads CLAUDE.md (~800 tokens loaded into context)
3. AI matches "create spec" → reads create-spec.md (~500 tokens loaded)
4. AI asks you the same Q&A questions (same as Phase A above)
5. AI writes the markdown ITSELF — no validation, no template
   - Might forget a section
   - Might use wrong heading level
   - Might skip [NEEDS CLARIFICATION] prefix
   - Might write to wrong path
   - Might overwrite existing file
6. AI uses the Write tool to save the file
   - No atomic write
   - No duplicate check
   - No path validation
7. AI tells you it's done
   - No structured success/failure
   - No token savings (prompt is still in context)
```

**Token cost comparison:**
- Old: ~1,300 tokens (CLAUDE.md routing + prompt file) loaded into context every time
- New: ~50 tokens (tool description in tool list) + 0 context tokens for workflow logic

The workflow logic, validation, and formatting now run in the server process — outside the LLM's context window entirely.

---

## 8. Sub-Agent Access to MCP Tools

When Claude Code spawns a sub-agent (via the Agent tool), that agent runs in the same session and has access to the same MCP servers. An implementer agent can call `get_project_context`, `claim_task`, `update_task_status`, etc.

This is where MCP becomes powerful for parallel work — each agent can claim tasks and update state through the server, avoiding file-based coordination conflicts. Instead of multiple agents trying to read and write the same YAML file, they call atomic tools that handle concurrency.

---

## 9. Tool Discovery Timing

Discovery happens during the initialization handshake when Claude Code starts or when an MCP server is added/restarted:

1. Claude Code launches the server process
2. Sends `initialize` → gets back capabilities
3. Sends `tools/list` → gets back all tools with their JSON schemas (auto-converted from Zod by the SDK)
4. Tool descriptions are added to the LLM's available tools (like Read, Write, Bash)

The Zod schemas in `server.tool()` are automatically converted to JSON Schema by the SDK and sent to the LLM. The LLM sees field names, types, descriptions, regex patterns — everything it needs to construct valid calls. This conversion happens **once at session start**, not on every call.

---

## 10. Zod as a Quality Floor + Token Optimizer

Two effects of Zod validation:

**Quality floor**: Without Zod, the AI *might* produce good output. With Zod, it *must* — bad structure is rejected before it hits disk. The worst-case output quality went from "AI forgot a section" to "structurally perfect, content might be weak."

**Token savings**: The AI no longer needs 500+ tokens of prompt instructions explaining the format. The Zod schema *is* the format definition, and it's enforced in code, not in context. The AI's context stays clean for creative work.

**Key insight**: Every rule encoded in Zod is a rule the AI doesn't need to hold in context. Zod schemas are effectively prompts that work 100% of the time.

### Exploiting this pattern

The more structural rules we move from prompt instructions into Zod schemas:
- The fewer tokens the AI needs in context
- The higher the guaranteed quality floor
- The more the AI can focus on content quality instead of format compliance

---

## 11. renderSpec vs writeMarkdown — Separation of Concerns

These serve completely different purposes:

- **`renderSpec(data: SpecData): string`** — Takes structured data, returns a markdown **string**. It's a template engine. It does NOT touch the filesystem. It's pure computation: data in, string out.

- **`writeMarkdown(path: string, content: string): void`** — Takes a string and a file path, writes the string **to disk** atomically. It doesn't know or care what the content is.

The flow:
```
structured data  →  renderSpec()  →  markdown string  →  writeMarkdown()  →  file on disk
     (input)        (template)        (intermediate)      (persistence)        (output)
```

They're separated because:
- You might want to render without writing (preview or validation)
- You might want to write something that isn't a spec (a plan, a project.md)
- Testing is easier — you can test rendering without filesystem side effects

### What's pure TypeScript vs what involves the LLM

**Pure TypeScript (no LLM):**
- `renderSpec()`, `renderPlan()`, `renderProjectMd()` — string building
- `validateSpec()`, `validatePlan()` — data validation
- `writeMarkdown()`, `readYaml()` — file I/O
- `projectPath()`, `codebasePath()` — path resolution
- `checkForLegacyPlans()` — file scanning
- All error formatting

**LLM-generated (creative content):**
- The actual text of objectives, requirement descriptions, acceptance criteria
- The Q&A conversation that gathers this content
- Deciding which tool to call and when

The MCP server is 100% deterministic code. No LLM calls are made from within the server. The LLM operates exclusively on the client side (Claude Code), and the server operates exclusively on the file system side.

---

## 12. Project-Specific Domain Context

### The problem

Different projects have different domain constraints. My-App is about W3C Verifiable Credentials with specific data model concerns. API-Service is about CAF questionnaires with specific Excel generation rules. When creating specs or plans, this domain knowledge matters.

### Client-side context file (current approach)

Loading a file like `project.md` (or any auxiliary `*.md` context file) into the AI's context:
- Costs tokens every session
- AI has to remember to load it
- Content is static text the AI interprets

### MCP resource/tool (recommended future approach)

A tool like `get_project_domain_context({project: "my-app", topic: "credentials"})`:
- Zero tokens until needed — the server injects context only when a relevant tool is called
- The server decides *what* context matters based on the action
- Creating a spec about credentials? Inject VC data model. About UI? Inject Angular patterns instead.
- Can inform auto-fix behavior: project-specific "verify" suggestions for my-app could include `curl` commands against the gateway API

This is the RAG-like piece of the system — injecting relevant domain knowledge at tool-call time, without permanently occupying the AI's context window.

---

## 13. Actors in Specs — Improving the Question

The current actor question is vague: "Who are the actors?"

Actors in spec terminology are **the entities that interact with the system being specified**:
- **Human roles**: admin, company user, auditor, developer
- **External systems**: gateway API, CouchDB, Veramo, third-party webhooks
- **Internal components**: scheduler, validation pipeline, background worker

A better question for the AI to ask:
> "Who or what interacts with this feature? List the human roles (e.g., admin, end user), external systems (e.g., APIs, databases), and internal components that either provide input to or consume output from this feature."

The `.describe()` annotation on the actors Zod field should also be improved to guide the LLM in constructing better actor definitions.

---

## 14. Validation Failure Loop Guardrails

### The risk

If the LLM repeatedly sends invalid data (e.g., `"id": "REQ-1"` instead of `"FR-001"`), Zod rejects it each time. The LLM retries, fails again, burning tokens in a loop.

### Mitigation strategies

**Prevention (highest impact, lowest cost):**
- Improve `.describe()` quality on all Zod fields — if the schema says `"FR-XXX pattern (e.g., FR-001, FR-002)"`, the LLM almost never gets it wrong on the first try
- Provide examples in descriptions: `.describe("Task ID in P{phase}.{task} format, e.g. P1.1, P2.3")`

**Detection:**
- Track consecutive failures per tool per session
- After N failures (e.g., 3), return a different error class: `"This tool has failed 3 times. Stop retrying and ask the user for help."`

**Escalation:**
- The escalation error should include all previous error messages so the user can see the pattern
- The AI should present the issue to the user rather than continuing to retry

---

## 15. Why the MCP Server Lives Inside Duncan

Benefits of the server being in the same repository:

- **Single `git clone`** gets everything — context, tools, server. No separate install.
- **Version coupling** — tool schemas and the project structure they operate on can't drift apart.
- **Config auto-detection** — the server walks up to find the repo root. Always works when it's inside the repo.
- **Development iteration** — change a template, rebuild, test. No publish/deploy cycle.
- **Offline-first** — everything works without network. HTTP mode is an *addition*, not a *replacement*.
- **stdio eliminates latency** — no HTTP round-trips, no serialization overhead beyond JSON-RPC. Tool calls are near-instant.

---

## 16. Future: Implementation Tools for Agents

The implementer agent currently discovers project conventions by reading files. This could become tool-assisted:

- **`scaffold_component({project, type, name})`** — generates Angular component or NestJS module following the project's conventions
- **`get_conventions({project, scope: "frontend"})`** — returns specific conventions (Angular 20 signals, not BehaviorSubject, inject() not constructor, etc.)
- **`validate_implementation({project, taskId})`** — runs the verify command from the plan task and returns pass/fail
- **`get_related_code({project, requirement: "FR-003"})`** — finds existing code related to a requirement

The pattern: anything the implementer agent currently figures out by reading multiple files could become a tool that gives it the answer instantly with fewer tokens.

---

## 17. Structured Workflow Augmentation — Where This Fits

### RAG vs Output Enforcement

**RAG** (Retrieval-Augmented Generation) improves the **input** side — fetching relevant context at query time and injecting it into the prompt. The model's weights don't change; you give it better information to reason over.

**Zod/MCP output enforcement** improves the **output** side — validating and constraining the structure of what gets persisted. It's not adding context to the input; it's policing the output.

### How they complement each other

```
Input side (what the LLM sees)          Output side (what gets saved)
───────────────────────────────         ─────────────────────────────
RAG: inject relevant context     →     Zod: validate & enforce structure
MCP resources: project context   →     MCP tools: template & persist
Better input = better reasoning  →     Better enforcement = better artifacts
```

The combination:
- **RAG/context injection** improves the quality of reasoning (better info → better decisions)
- **Zod/output enforcement** improves the quality of artifacts (bad structure can't slip through)

Project-specific context (section 12) is the RAG-like piece. Zod schemas are the enforcement piece. Together they form a full pipeline: **smart input → creative reasoning → enforced output**.

### Quality auto-fix: the middle ground

Between "inject better context" and "reject bad output" there's a third option: **auto-fix**. The server detects weak patterns in the output and improves them before persisting:

- `verify: "check that it works"` → auto-fixed to a machine-checkable command
- Project-specific auto-fixes informed by domain context (e.g., My-App verify fields get credential-related commands)

The response includes an `autoFixes` array so the AI and user see what was changed:
```json
{
  "success": true,
  "autoFixes": [
    {"field": "tasks.P1.2.verify", "original": "check it works", "fixed": "npm test --passWithNoTests"}
  ]
}
```

This creates a three-layer quality pipeline:
1. **Context injection** → better first-attempt quality
2. **Auto-fix** → catch and improve common weak patterns
3. **Validation rejection** → hard stop for structurally invalid output

---

## Architecture Summary

```
┌──────────────────────────────────────────────────────────────┐
│                        AI Client                             │
│   (Claude Code / Cursor / VS Code)                          │
│                                                              │
│   Handles: conversation, creative reasoning, Q&A             │
│   Knows: tool names + input schemas (from discovery)        │
└──────────────┬───────────────────────────┬───────────────────┘
               │ stdin (JSON-RPC request)  │ stdout (JSON-RPC response)
               ▼                           │
┌──────────────────────────────────────────────────────────────┐
│                    MCP Server (Node.js process)              │
│                                                              │
│   ┌─────────────┐  ┌──────────────┐  ┌───────────────────┐  │
│   │   index.ts   │  │  config.ts   │  │  StdioTransport   │  │
│   │ (registers   │  │ (finds repo  │  │  (reads stdin,    │  │
│   │  all tools)  │  │  root, paths)│  │  writes stdout)   │  │
│   └──────┬───────┘  └──────────────┘  └───────────────────┘  │
│          │                                                    │
│   ┌──────▼────────────────────────────────────────────────┐  │
│   │                    Tools Layer                         │  │
│   │                                                        │  │
│   │  create-spec.ts   create-plan.ts   list-projects.ts   │  │
│   │  state.ts         claim-task.ts    get-next-tasks.ts  │  │
│   │  init-project.ts  complete-milestone.ts               │  │
│   │  get-project-context.ts                               │  │
│   │                                                        │  │
│   │  Each tool: Zod input schema → handler logic → result │  │
│   └──────┬──────────────┬──────────────┬──────────────────┘  │
│          │              │              │                      │
│   ┌──────▼──────┐ ┌────▼─────┐ ┌──────▼──────┐              │
│   │  Validation │ │ Templates│ │    Utils    │              │
│   │             │ │          │ │             │              │
│   │ schemas.ts  │ │ spec.ts  │ │ files.ts    │              │
│   │ (zod rules, │ │ plan.ts  │ │ (atomic     │              │
│   │  FR checks, │ │ project  │ │  read/write,│              │
│   │  parallel   │ │ .ts      │ │  path       │              │
│   │  safety)    │ │ (render  │ │  resolution)│              │
│   │             │ │  markdown│ │             │              │
│   │ legacy-     │ │  from    │ │ errors.ts   │              │
│   │ gate.ts     │ │  data)   │ │ (ToolError, │              │
│   │ (XML        │ │          │ │  codes,     │              │
│   │  detection) │ │          │ │  suggestions│              │
│   └─────────────┘ └──────────┘ └─────────────┘              │
│                                                              │
└──────────────────────────────────────────────────────────────┘
               │
               ▼
┌──────────────────────────────────────────────────────────────┐
│                     File System                              │
│                                                              │
│  workspaces/{ws}/projects/{name}/                            │
│    specs/*.md          ← create_spec writes here            │
│    plans/*.md          ← create_plan writes here            │
│    state/meta.yaml     ← state tools read/write here        │
│    state/milestones/   ← milestone state (gitignored)       │
│    project.md          ← get_project_context reads this     │
│                                                              │
│  codebases/{name}/     ← project repos (gitignored)        │
└──────────────────────────────────────────────────────────────┘
```
