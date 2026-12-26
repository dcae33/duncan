#!/usr/bin/env bash
# SessionStart adapter: inject the relevance-scoped memory CORE into context.
#
# The repo owns its memory (not a host LLM's store): assistant/memory/ in a root with no
# instance.yaml, and each mounted workspace's memory/ folder in a root with one. This hook
# surfaces the GLOBAL core each session (cross-cutting facts that apply to any project); a
# session's project-scoped memories are pulled on demand by the `recall` CLI command once the
# project is known. DERIVED, not authoritative: pointers only, bodies on demand.
#
# The core is computed live by `recall` (scope derived from each memory's name). In workspace
# mode recall prints each workspace's index under a heading that names the workspace and its
# boundary. Titles only: above about 10,000 characters the host replaces a hook's output with a
# 2 KB preview, so a full index would never reach the session. If that command is unavailable or
# fails (a fresh clone, an unbuilt CLI), the hook falls back to every title (one list per
# workspace, each under its heading), so a session is never left without memory context. The
# fallback reads instance.yaml and workspace.yaml with awk and sed so it needs nothing but a shell.
#
# A workspace's memory/CORE.md, when it has one, is printed in full ahead of the titles, but only
# where the root's CLAUDE.md does not load the sheet .ai/rules.md, which holds those lines already
# (as before the init files are made again after an upgrade). Core rules share the budget, so the
# titles get what they leave.
#
# When a workspace's memory is due for compaction, one line says so. Nothing here starts a model.
#
# A whole suite that failed in the night is named in a line until it is answered.
#
# Each plan built whose looks wait for the person is named in one line, within its own limit; the
# plans past it are counted in a last line, never dropped without a word.
#
# First of all comes what rules-status says at a start: that the checked rules hold nothing here and
# why, the rules for the main session alone, which no subagent is given since the host runs this hook
# for none, the rules that are off, the rule files that could not be read, and what changed in the sheet
# since the host read it. With nothing to say it prints nothing and takes nothing. When the engine's
# command cannot run at all, nothing holds the rules, and the hook says so in its own words, with the
# files of the rules for the main session alone.
#
# A run that continues a conversation (the input's source is resume, or fork for a copy of one)
# already holds what the start printed, so the hook prints nothing and does nothing then. Any other
# source, an input it cannot read or none is a start.
#
# In a folder below the root the pointers there (src/rules/reach.ts) run this hook twice, told the root:
# once as at the root, and before it once with the word "below", which prints only that a session
# belongs at the root and then the sheet, since the host drops what the root's CLAUDE.md imports there
# without a word. Each run has a hook's whole room for itself.
set -euo pipefail

started_in=""
started_json=""
if [[ ! -t 0 ]]; then
  input="$(cat 2>/dev/null || true)"
  started_as="$(sed -n 's/.*"source"[[:space:]]*:[[:space:]]*"\([a-z]*\)".*/\1/p' <<< "$input" 2>/dev/null | head -n 1 || true)"
  started_in="$(sed -n 's/.*"cwd"[[:space:]]*:[[:space:]]*"\([^"\\]*\)".*/\1/p' <<< "$input" 2>/dev/null | head -n 1 || true)"
  # The folder as the input writes it, escapes and all, to be handed on inside JSON: a Windows path holds backslashes.
  started_json="$(sed -nE 's/.*"cwd"[[:space:]]*:[[:space:]]*"(([^"\\]|\\.)*)".*/\1/p' <<< "$input" 2>/dev/null | head -n 1 || true)"
  case "$started_as" in resume | fork) exit 0 ;; esac
fi

root="${CLAUDE_PROJECT_DIR:-.}"
source "$(dirname "${BASH_SOURCE[0]}")/engine-dir.sh" 2>/dev/null || exit 0
index="$root/assistant/memory/MEMORY.md"
cli="$engine/mcp-server/dist/cli.js"
# A compacted conversation holds no rule and no passage it was given, so each may be given again.
if [[ "${started_as:-}" == compact ]]; then
  printf '%s' "$input" | NODE_OPTIONS= node "$engine/mcp-server/dist-hooks/memory-reminder.mjs" >/dev/null 2>&1 || true
fi
instance="$root/instance.yaml"
budget=9000
core_limit=3000
waiting_limit=1500
night_limit=800
room_limit=8000
# What a hook's text may hold, less the words before and after the sheet.
sheet_limit=9000

# Say compaction is due, when it is, and leave the rest of the budget to what follows.
print_due_line() {
  local line
  [[ -f "$cli" ]] || return 0
  line="$(node "$cli" memory-scan '{"dueLine":true}' 2>/dev/null || true)"
  [[ -n "$line" ]] || return 0
  printf '%s\n\n' "$line"
  due_length=$((${#line} + 2))
}

# Name the plans whose looks wait for the person, and leave the rest of the budget to what follows.
print_waiting_lines() {
  local lines
  [[ -f "$cli" ]] || return 0
  lines="$(node "$cli" looks "{\"startLines\":true,\"limit\":$waiting_limit}" 2>/dev/null || true)"
  [[ -n "$lines" ]] || return 0
  printf '%s\n\n' "$lines"
  budget=$((budget - ${#lines} - 2))
}

# Name each project whose whole suite failed in the night and was not answered, as the night wrote it.
print_night_lines() {
  local lines
  lines="$(cat "$root"/assistant/tests/*/night-failed.line 2>/dev/null || true)"
  [[ -n "$lines" ]] || return 0
  lines="${lines:0:$night_limit}"
  printf '%s\n\n' "$lines"
  budget=$((budget - ${#lines} - 2))
}

# Give the page of now of the project the session is about, else name those that have one, and the files over their limits. Node starts only where a page is there.
print_room_lines() {
  local lines folder page found="" name path
  [[ -f "$cli" ]] || return 0
  while IFS=$'\t' read -r name path; do
    for page in "$root/$path"/projects/*/now.md; do [[ ! -f "$page" ]] || found=yes; done
  done <<< "$([[ ! -f "$instance" ]] || workspace_rows || true)"
  if [[ ! -f "$instance" ]]; then
    for page in "$root"/domains/*/projects/*/now.md; do [[ ! -f "$page" ]] || found=yes; done
  fi
  [[ -n "$found" ]] || return 0
  # The page goes before the titles, which keep a little room.
  lines="$(node "$cli" room-start "{\"cwd\":\"$started_json\",\"limit\":$((budget > 2000 ? budget - 1000 : 1000))}" 2>/dev/null || true)"
  [[ -n "$lines" ]] || return 0
  lines="${lines:0:$room_limit}"
  printf '%s\n\n' "$lines"
  budget=$((budget - ${#lines} - 2))
}

# The titles of an index's `- [Title](file.md)` lines.
index_titles() {
  sed -n 's/^[[:space:]]*-[[:space:]]*\[\([^]]*\)\](.*$/- \1/p' "$1" 2>/dev/null || true
}

# Print titles, cut at a line end when they run past a length, saying so.
print_titles() {
  if ((${#1} > $2)); then
    local cut="${1:0:$2}"
    printf '%s\n%s\n' "${cut%$'\n'*}" "${3:-(more in the index)}"
  else
    printf '%s\n' "$1"
  fi
}

# The files of the rules for the main session alone, for a start whose engine cannot give them.
main_session_files() {
  local name path
  {
    grep -lE '^for:[[:space:]]*["'\'']?main-session' "$engine"/domains/it/rules/*.md "$root"/assistant/memory/rules/*.md || true
    while IFS=$'\t' read -r name path; do
      [[ -z "$path" ]] || grep -lE '^for:[[:space:]]*["'\'']?main-session' "$root/$path"/memory/rules/*.md || true
    done <<< "$(workspace_rows || true)"
  } 2>/dev/null | sed 's/$/, /' | tr -d '\n' | sed 's/, $//'
}

# Give the rules for the main session alone, and say what is wrong with the rules here, when anything is.
print_rules_status() {
  local lines="" why="" not_given
  if ! command -v node >/dev/null 2>&1; then
    why="node cannot be found"
  elif [[ ! -f "$cli" ]]; then
    why="the engine's command ${engine_prefix}mcp-server/dist/cli.js is not built"
  elif ! lines="$(node "$cli" rules-status '{"short":true}' 2>/dev/null)"; then
    why="the engine's command failed"
  fi
  if [[ -n "$why" ]]; then
    lines="Nothing holds the rules in this session: $why, so no rule is checked or said and the rules are words only. Tell the person before any work."
    not_given="$(main_session_files)"
    [[ -z "$not_given" ]] || lines+=$'\n'"The rules for the main session alone could not be given here: read the rule line of each of these files before any work: $not_given."
  fi
  [[ -n "$lines" ]] || return 0
  printf '%s\n\n' "$lines"
  budget=$((budget - ${#lines} - 2))
}

# Whether the root's CLAUDE.md loads the sheet, which then holds the core rules.
sheet_loaded() {
  grep -qE '^@\.ai/rules\.md[[:space:]]*$' "$root/CLAUDE.md" 2>/dev/null
}

# The non-empty lines of a text.
count_lines() {
  local count
  count="$(printf '%s\n' "$1" | grep -c . || true)"
  echo "${count:-0}"
}

# Core rules for "label<TAB>file" lines, each under a heading. When they cannot all fit the limit,
# the shares go by need: the smaller files whole, the larger ones what is left in equal parts, so
# only the excess is left out, and each cut says how many lines are missing and where they are.
print_core() {
  local rows="$1" label file count=0 total=0 text index left room size fair kept missing shown
  local -a labels=() files=() sizes=() shares=()
  while IFS=$'\t' read -r label file; do
    [[ -n "$file" && -s "$file" ]] || continue
    text="$(cat "$file")"
    labels+=("$label")
    files+=("$file")
    sizes+=("${#text}")
    count=$((count + 1))
    total=$((total + ${#text}))
  done <<< "$rows"
  ((count > 0)) || return 0
  if ((total > core_limit)); then
    room=$core_limit
    left=$count
    while read -r size index; do
      fair=$((room / left))
      if ((size < fair)); then shares[index]=$size; else shares[index]=$fair; fi
      room=$((room - shares[index]))
      left=$((left - 1))
    done < <(for index in "${!sizes[@]}"; do printf '%s %s\n' "${sizes[index]}" "$index"; done | sort -n)
  else
    for index in "${!sizes[@]}"; do shares[index]=$core_limit; done
  fi
  for index in "${!files[@]}"; do
    text="$(cat "${files[index]}")"
    echo "## Core rules: ${labels[index]}"
    echo "Act on these without being asked."
    echo
    if ((${#text} > shares[index])); then
      kept="${text:0:${shares[index]}}"
      kept="${kept%$'\n'*}"
      missing=$(($(count_lines "$text") - $(count_lines "$kept")))
      shown="${files[index]#"$root"/}"
      printf '%s\n(core rules cut here, over the limit: %s more %s in %s)\n' "$kept" "$missing" "$([[ $missing == 1 ]] && echo line || echo lines)" "$shown"
    else
      printf '%s\n' "$text"
    fi
    echo
  done
}

# The mounted workspaces as "name<TAB>path" lines, in instance order. A path that is absolute or
# climbs out of the root is skipped; the engine refuses those, and a fallback has no business
# reading them.
workspace_rows() {
  awk '
    function value(line) {
      sub(/^[^:]*:[ \t]*/, "", line)
      sub(/[ \t]+#.*$/, "", line)
      gsub(/\r/, "", line)
      gsub(/^["\047]|["\047][ \t]*$/, "", line)
      return line
    }
    function flush() {
      if (name != "" && path != "") print name "\t" path
      name = ""; path = ""
    }
    /^workspaces:/ { inside = 1; next }
    /^[^ \t#-]/ { if (inside) flush(); inside = 0 }
    !inside { next }
    /^[ \t]*-/ { flush(); sub(/^[ \t]*-[ \t]*/, "") }
    /^[ \t]*name:/ { name = value($0) }
    /^[ \t]*path:/ { path = value($0) }
    END { if (inside) flush() }
  ' "$instance" 2>/dev/null | while IFS=$'\t' read -r name path; do
    case "$path" in /* | *..* | "") continue ;; esac
    printf '%s\t%s\n' "$name" "$path"
  done
}

# A workspace's boundary from its workspace.yaml, or nothing.
workspace_boundary() {
  sed -n 's/^boundary:[ \t]*//p' "$root/$1/workspace.yaml" 2>/dev/null | head -n 1 | tr -d '"\047\r '
}

# Whether the person allowed the host to load what the root's CLAUDE.md imports into the folder of this
# session, as the host keeps it in its own file; the sheet then arrives with it. Not known is no.
sheet_arrives() {
  local shared
  sheet_loaded && [[ -n "$started_in" ]] || return 1
  # The host keeps the yes under the top of the repository, for a worktree that of the one it belongs to.
  shared="$(env -u GIT_DIR -u GIT_WORK_TREE -u GIT_COMMON_DIR git -C "$started_in" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" || return 1
  [[ "$shared" == */.git ]] || return 1
  NODE_OPTIONS= node -e 'const [, file, folder] = process.argv; process.exit(JSON.parse(require("fs").readFileSync(file, "utf8")).projects[folder].hasClaudeMdExternalIncludesApproved === true ? 0 : 1)' "${CLAUDE_CONFIG_DIR:-${HOME:-}}/.claude.json" "${shared%/.git}" 2>/dev/null
}

# Where a session belongs, then the sheet: whole, or the whole lines that fit and how many are left.
print_below() {
  local sheet="$root/.ai/rules.md" text kept
  echo "This session was started in ${started_in:-a folder below the root} and not at Duncan's root, $root, where a session of Duncan belongs. Tell the person so before any work. Every path and every command that Duncan names is read from the root."
  [[ -s "$sheet" ]] && ! sheet_arrives || return 0
  text="$(cat "$sheet")"
  echo
  if ((${#text} <= sheet_limit)); then
    printf '%s\n' "$text"
    return 0
  fi
  kept="${text:0:$sheet_limit}"
  kept="${kept%$'\n'*}"
  printf '%s\n(%s more lines of these rules do not fit here: read %s before any work)\n' "$kept" "$(($(count_lines "$text") - $(count_lines "$kept")))" "$sheet"
}

if [[ "${1:-}" == below ]]; then
  print_below
  exit 0
fi

print_rules_status
print_waiting_lines
print_night_lines
print_room_lines

# Workspace mode: instance.yaml lists the workspaces.
if [[ -f "$instance" ]]; then
  rows="$(workspace_rows || true)"

  # No workspace has an index (a fresh instance) → emit nothing, succeed.
  found=0
  while IFS=$'\t' read -r name path; do
    if [[ -f "$root/$path/memory/MEMORY.md" && -n "$name" ]]; then found=$((found + 1)); fi
  done <<< "$rows"
  [[ "$found" -gt 0 ]] || exit 0

  core_rows=""
  if ! sheet_loaded; then
    while IFS=$'\t' read -r name path; do
      [[ -n "$name" ]] || continue
      core_rows+="workspace $name"$'\t'"$root/$path/memory/CORE.md"$'\n'
    done <<< "$rows"
  fi
  core_rules="$(print_core "$core_rows")"
  if [[ -n "$core_rules" ]]; then
    printf '%s\n\n' "$core_rules"
    budget=$((budget - ${#core_rules} - 2))
  fi

  due_length=0
  print_due_line
  budget=$((budget - due_length))

  # Preferred path: recall's labelled, relevance-gated titles for every workspace.
  if [[ -f "$cli" ]] && core="$(node "$cli" recall "{\"titles\":true,\"budget\":$budget}" 2>/dev/null)" && [[ -n "$core" ]]; then
    printf '%s\n\n' "$core"
    echo "_Project-scoped memories load on demand:_ \`node ${engine_prefix}mcp-server/dist/cli.js recall '{\"project\":\"<name>\"}'\`"
  else
    # Fallback: each workspace's titles under its own heading. Only when they cannot all fit does
    # each workspace get an equal share, so one long index cannot crowd out the next.
    room=$((budget - 200 * found))
    total=0
    while IFS=$'\t' read -r name path; do
      [[ -n "$name" && -f "$root/$path/memory/MEMORY.md" ]] || continue
      titles="$(index_titles "$root/$path/memory/MEMORY.md")"
      total=$((total + ${#titles}))
    done <<< "$rows"
    if ((total > room)); then share=$((room / found)); else share=$room; fi
    while IFS=$'\t' read -r name path; do
      [[ -n "$name" && -f "$root/$path/memory/MEMORY.md" ]] || continue
      boundary="$(workspace_boundary "$path" || true)"
      if [[ -n "$boundary" ]]; then
        echo "## Memory index: workspace $name (boundary: $boundary)"
      else
        echo "## Memory index: workspace $name"
      fi
      echo "Titles only. When one bears on the task, find it in $path/memory/MEMORY.md and read its file."
      echo
      print_titles "$(index_titles "$root/$path/memory/MEMORY.md")" "$share"
      echo
    done <<< "$rows"
  fi
  exit 0
fi

# Legacy mode. Absent index (e.g. a fresh clone) → emit nothing, succeed.
[[ -f "$index" ]] || exit 0

core_rules=""
sheet_loaded || core_rules="$(print_core "memory"$'\t'"$root/assistant/memory/CORE.md")"
if [[ -n "$core_rules" ]]; then
  printf '%s\n\n' "$core_rules"
  budget=$((budget - ${#core_rules} - 2))
fi

due_length=0
print_due_line
budget=$((budget - due_length))

# Preferred path: the relevance-gated global core, computed live by `recall`.
if [[ -f "$cli" ]] && core="$(node "$cli" recall "{\"titles\":true,\"budget\":$budget}" 2>/dev/null)" && [[ -n "$core" ]]; then
  printf '%s\n\n' "$core"
  echo "_Project-scoped memories load on demand:_ \`node ${engine_prefix}mcp-server/dist/cli.js recall '{\"project\":\"<name>\"}'\`"
else
  # Fallback: every title, so memory context is never lost.
  echo "## Operator memory index — assistant/memory/MEMORY.md"
  echo "Titles only. When one bears on the task, find it in assistant/memory/MEMORY.md and read its file."
  echo
  print_titles "$(index_titles "$index")" "$((budget - 200))"
fi
