#!/bin/sh
# t/1248 completion sweep: inline cosine-threshold literals not caught by the
# named-constant grep of 2026-12-05. Reads origin/main only.
cd "$(git rev-parse --show-toplevel)" || exit 1
R=${1:-origin/main}
PAT='(sim|cos|Sim|Cos)[A-Za-z_]*[])]* *(>=|<=|>|<|-ge|-gt|-le|-lt) *0?\.[0-9]+'
git grep -nE "$PAT" "$R" -- lib scripts taxonomy-editor/src taxonomy-editor/server \
  | grep -viE 'test|node_modules|\.md:|fixtures' \
  | cut -c12-260
