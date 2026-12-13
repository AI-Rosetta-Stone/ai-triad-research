cd C:/Users/jsnov/repos/ai-triad-research/.worktrees/cc10-refactor

# Remove the backup file
Remove-Item summary-viewer/src/renderer/components/KeyPointsPane.tsx.bak
Remove-Item taxonomy-editor/complexity-baseline.json

git add -A

# Commit with all changes
git commit -m "refactor: update CC ≤ 10 baseline for all 14 files (t/3821)

- Toolbar.tsx: extract helper functions
- promptPreview.ts: simplify nested conditionals
- analytics.ts: extract query helpers
- lib/eslint-rules/complexity-baseline.json: update with threshold 10
- summary-viewer/complexity-baseline.json: update with threshold 10"

git push origin refactor/cc10-20261212
