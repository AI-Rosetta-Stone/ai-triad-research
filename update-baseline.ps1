cd C:/Users/jsnov/repos/ai-triad-research/.worktrees/cc10-refactor

# Update complexity baseline for taxonomy-editor
node lib/eslint-rules/generate-complexity-baseline.mjs --root . --baseline lib/eslint-rules/complexity-baseline.json --threshold 10 --scan taxonomy-editor/src --ext ts,tsx

# Update complexity baseline for summary-viewer
node lib/eslint-rules/generate-complexity-baseline.mjs --root . --baseline summary-viewer/complexity-baseline.json --threshold 10 --scan summary-viewer/src --ext ts,tsx

# Commit and push
git add -A
git commit -m "refactor: update complexity baseline to threshold 10 for CC10 refactoring (t/3821)"
git push origin refactor/cc10-20261212
