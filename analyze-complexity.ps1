#!/usr/bin/env pwsh
# Copyright (c) 2026 Refactorer. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Analyze complexity for all 14 files

$worktree = "C:/Users/jsnov/repos/ai-triad-research/.worktrees/cc10-refactor"

$summaryViewerFiles = @(
  "src/main/fileIO.ts",
  "src/renderer/components/DocumentPane.tsx",
  "src/renderer/components/KeyPointsPane.tsx"
)

$taxEditorFiles = @(
  "src/renderer/hooks/useDebateStore/slices/sessionSlice.ts",
  "src/server/community/analytics.ts",
  "src/renderer/utils/promptPreview.ts",
  "src/renderer/components/debate/NewDebateDialog.tsx",
  "src/server/routes/chat.ts",
  "src/renderer/components/taxonomy/PovTab.tsx",
  "src/renderer/components/shared/Toolbar.tsx",
  "src/renderer/utils/convergenceScoring.ts",
  "src/renderer/components/organizations/OrganizationDetail.tsx",
  "src/renderer/components/sync/SyncDiagnosticsDialog.tsx",
  "src/renderer/bridge/resilience.ts"
)

Write-Host "=== Analyzing summary-viewer files ===" -ForegroundColor Cyan
Set-Location (Join-Path $worktree "summary-viewer")
foreach ($file in $summaryViewerFiles) {
  Write-Host "Checking $file..."
  npx eslint $file 2>&1 | Select-String "complexity" | ForEach-Object {
    Write-Host $_ -ForegroundColor Yellow
  }
}

Write-Host "`n=== Analyzing taxonomy-editor files ===" -ForegroundColor Cyan
Set-Location (Join-Path $worktree "taxonomy-editor")
foreach ($file in $taxEditorFiles) {
  Write-Host "Checking $file..."
  npx eslint src/$file 2>&1 | Select-String "complexity" | ForEach-Object {
    Write-Host $_ -ForegroundColor Yellow
  }
}

Write-Host "`n=== Analysis complete ===" -ForegroundColor Green
