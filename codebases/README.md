# Codebases

Clone project repositories here. This directory is gitignored except for this README.

## Convention

- Directory name **must match** the project context name in `workspaces/{ws}/projects/`
- Example: `workspaces/main/projects/my-app/` context pairs with `codebases/my-app/`
- Codebases stay here at the root, in no workspace, and are cloned per machine. A workspace never contains a codebase.
- Clones only, no symlinks

## Populating After Fresh Clone

After cloning Duncan, clone each project's codebase into this directory:

```bash
cd codebases/
git clone <repo-url> <project-name>
```

The project-name must match the directory name under `workspaces/*/projects/`. Check each project's `project.md` for the repository URL.

## What Gets Ignored

The entire `codebases/` directory is gitignored (except this README). Nothing you clone here will appear in Duncan git status.

---

TODO: Analyse where symlinks could benefit the repo in the future.
