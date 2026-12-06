# Sourced by the hook scripts, never run: finds the engine from where the hooks sit, two folders up, so
# the hooks work at the root of a single-root layout and inside engine/{version}/ of an install. The
# root stays the project folder the host names (CLAUDE_PROJECT_DIR), which the built commands are told.
#
# Sets: engine         the engine folder, absolute
#       engine_prefix  the engine's path as read from the root, with a trailing slash, empty at the root
engine="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
root_folder="$(cd "${CLAUDE_PROJECT_DIR:-.}" 2>/dev/null && pwd || true)"
engine_prefix=""
if [[ -n "$root_folder" && "$engine" != "$root_folder" ]]; then engine_prefix="${engine#"$root_folder"/}/"; fi
if [[ -n "${CLAUDE_PROJECT_DIR:-}" ]]; then export DUNCAN_ROOT="$CLAUDE_PROJECT_DIR"; fi
