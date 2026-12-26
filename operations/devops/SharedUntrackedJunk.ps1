# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# The junk and suspicious-file classes for UNTRACKED files in a shared checkout (t/2222, t/2473, t/3634), used by check-shared-drift.ps1
# and shared-folder-alerts.ps1 (t/3531). It only reads: whoever removes a file does that itself.
#   JunkPaths:          0-byte files anywhere in the tree
#   ShellFragmentPaths: those of them whose name carries a shell metacharacter or control character (the t/2112 word-split signature)
#   SuspiciousPaths:    non-empty, extension-less files inside source directories (shell-quoting debris)
#   UnreadablePaths:    listed files that are there but could not be read, so were not classified
# Paths under .worktrees/ are other agents' own work and are skipped.
function Get-SharedUntrackedJunk {
    param([Parameter(Mandatory)][string]$RepoRoot, [AllowEmptyCollection()][string[]]$Untracked = @())
    $shellMetaChars = [char[]]('`', '{', '}', '[', ']', '(', ')', '$', '|', [char]39, [char]34)
    $sourceDirs = @('taxonomy-editor/src/', 'taxonomy-editor/lib/', 'lib/', 'engineering/', 'operations/', 'research/')
    # OS-locked files confirmed as junk but un-deletable until host restart. Remove when the file clears.
    $knownOsLocked = @('engineering/tech-lead/fail-open')
    $junk = @(); $fragments = @(); $suspicious = @(); $unreadable = @()
    foreach ($f in $Untracked) {
        if ($f -match '^\.worktrees[\\/]') { continue }
        try {
            # t/3634: -LiteralPath so `[`, `]`, backtick etc. in the name are NOT treated as PowerShell wildcards.
            $item = Get-Item -LiteralPath (Join-Path $RepoRoot $f) -Force -ErrorAction Stop
            if ($item.Length -eq 0) {
                $junk += $f
                $leaf = [IO.Path]::GetFileName($f)
                $hasControl = @($leaf.ToCharArray() | Where-Object { [int]$_ -lt 32 }).Count -gt 0
                if ($leaf.IndexOfAny($shellMetaChars) -ge 0 -or $hasControl) { $fragments += $f }
            } else {
                $normalized = $f -replace '\\', '/'
                $inSourceDir = @($sourceDirs | Where-Object { $normalized.StartsWith($_) })
                if ($inSourceDir.Count -gt 0 -and [IO.Path]::GetExtension($item.Name) -eq '' -and $normalized -notin $knownOsLocked) { $suspicious += $f }
            }
        } catch {
            # Gone since it was listed is nothing to report; anything else means it was not checked.
            if ($_.Exception -isnot [System.Management.Automation.ItemNotFoundException]) { $unreadable += $f }
        }
    }
    [pscustomobject]@{ JunkPaths = @($junk); ShellFragmentPaths = @($fragments); SuspiciousPaths = @($suspicious); UnreadablePaths = @($unreadable) }
}
