# Migrate Project into Monorepo

**Purpose**: Migrate an existing project codebase into the ai-integrations monorepo. Ensures the codebase is cloned into `codebases/`, context files are updated, and everything works together.

---

## Prerequisites

Before starting, verify:
- [ ] Project context exists at `workspaces/{ws}/projects/{name}/`
- [ ] `project.md` and `load-{name}.md` exist for the project
- [ ] `state/meta.yaml` exists with valid skeleton
- [ ] Git remote URL is known for the codebase
- [ ] `codebases/` directory exists at repo root

---

## Steps

### 1. Clone codebase
```bash
cd codebases/
git clone {remote-url} {name}
```
Directory name **must** match the project context name in `workspaces/*/projects/`.

### 2. Verify gitignore
```bash
git status --porcelain codebases/{name}/
```
Should show nothing -- the `/codebases/*` gitignore pattern must exclude it.

### 3. Update project.md location
Ensure `## Location` section uses the convention:
```
**Context**: `workspaces/{ws}/projects/{name}/`
**Codebase**: `codebases/{name}/`
```
No absolute paths. Sub-projects listed as relative paths within codebase.

### 4. Verify loader
Read `load-{name}.md` and confirm paths are monorepo-relative (e.g., `workspaces/{ws}/projects/{name}/project.md`).

### 5. Validate access
From repo root, confirm both context and codebase are accessible:
```bash
test -f workspaces/{ws}/projects/{name}/project.md && test -d codebases/{name}/.git && echo "OK"
```

---

## Common Gotchas
- Multi-repo projects (e.g., frontend + backend) clone the parent directory, not individual repos
- Projects sharing a codebase (e.g., shared-platform + cli-tool) point to the same `codebases/` entry
- Never commit codebase contents to ai-integrations

---

**Version**: 1.0
**Created**: 2026-04-02
