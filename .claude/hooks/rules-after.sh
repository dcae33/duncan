#!/usr/bin/env bash
# PostToolUse adapter on Bash: look at the files a shell step named, for a text a rule forbids.
#
# The rules guard notes before a shell step how often each forbidden sign stands in each file the line
# names; this counts again once the step is done and tells the agent what was added. A step that left
# no note ends here, before node starts, and so does one whose note holds only the sizes of files of
# which stat says what it said before the step: size, place on the disk and time of last change, which
# no program can set. Where stat fails or prints another form, node looks. An absent entry, an unbuilt dist, a missing node, input it
# cannot parse: every one exits zero and prints nothing, and nothing is stopped.
set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/engine-dir.sh" 2>/dev/null || exit 0
entry="$engine/mcp-server/dist-hooks/rules-after.mjs"

# Whether each file a note lies beside is still as it was, or still not there.
unchanged() {
  local size inode changed path expected="" files=()
  while IFS=' ' read -r size inode changed path; do
    if [[ "$size" == - ]]; then
      [[ ! -e "$path" ]] || return 1
    else
      files+=("$path")
      expected+="$size $inode $changed $path"$'\n'
    fi
  done < "$1"
  (( ${#files[@]} == 0 )) || [[ "$(stat -L -c '%s %i %.9Z %n' -- "${files[@]}" 2>/dev/null)"$'\n' == "$expected" ]]
}

shopt -s nullglob
folder="${CLAUDE_PROJECT_DIR:-$engine}/assistant/rules/after"
notes=("$folder/"*.json)
(( ${#notes[@]} > 0 )) || exit 0
[[ -f "$entry" ]] || exit 0

input="$(cat 2>/dev/null)" || exit 0
step_id='"tool_use_id"[[:space:]]*:[[:space:]]*"([^"\]+)"'
if [[ "$input" =~ $step_id ]]; then
  # The name the guard gave the note of this step.
  name="${BASH_REMATCH[1]//[^A-Za-z0-9_-]/}"
  note="$folder/${name:0:120}"
  [[ -f "$note.json" ]] || exit 0
  if [[ -s "$note.sized" ]] && unchanged "$note.sized"; then
    rm -f "$note.json" "$note.sized"
    exit 0
  fi
fi

# NODE_OPTIONS is cleared for the reason rules-guard.sh gives.
NODE_OPTIONS= node "$entry" <<< "$input" 2>/dev/null || exit 0
