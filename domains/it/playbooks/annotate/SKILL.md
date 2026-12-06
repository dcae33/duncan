---
name: annotate
description: Start annotate mode — front a running frontend with the annotation proxy so the operator can point at elements in the browser; or stop it
argument-hint: <alias> | stop
model-tier: light
classification: recall
classification-reason: Resolves a registry alias and starts or stops one known process; no judgement beyond reading the registry and reporting the URL.
---

# Annotate

Annotate mode fronts a running dev server with the annotation proxy. The operator browses the proxy's port, points at elements, and every mark lands stamped with its project and pointed at from that project's todos.

## Input

`$ARGUMENTS` is a launch-registry alias (`shop`, `shop-admin`, …) or the word `stop`.

## Process

### Start (`/annotate <alias>`)

1. Confirm the dev server is up. Resolve where it should be with `node mcp-server/dist/cli.js launch-ui '{"alias":"<alias>"}'` (prints, never runs) and check the target answers. If it does not, tell the operator which command starts it and stop here — a proxy on a dead target is a confusing 502.
2. Start the proxy as a background long-running process: `node mcp-server/dist/cli.js annotate-proxy '{"alias":"<alias>"}'`.
3. Tell the operator the URL to open — the proxy's port (default `http://127.0.0.1:7318`), never the dev server's — and that marks stamp the entry's project and appear in its todos.
4. If the registry has no entry for the alias, the command refuses naming the ones it has; relay that and the registry path. Never guess a target.

### Stop (`/annotate stop`)

End the background proxy process and say the marks already taken are on disk (`node mcp-server/dist/cli.js marks '{}'` lists them).

## Rules

- Never start the dev server itself unless the operator asks; that process is theirs.
- Never modify the proxied project.
- The marks obligations in `domains/it/agent-rules.md` apply for the rest of the session: check marks when working in UI mode, and recognise "I marked it" without a command being named.
