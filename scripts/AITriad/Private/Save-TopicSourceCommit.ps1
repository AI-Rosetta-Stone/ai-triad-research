# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Save-TopicSourceCommit {
    <#
    .SYNOPSIS
        Commits the named documents' folders in a new topic's sources repository (t/3231).
    .DESCRIPTION
        Acts only on a topic made by setup (setup/flow.json) whose documents are in <topic>/sources with its own
        repository; anything else, the AI topic included, is left alone. Paths are named, never '.', nothing is
        pushed, and a commit that cannot be made is a warning: the documents stay saved.
    #>
    [CmdletBinding()]
    [OutputType([void])]
    param(
        [Parameter(Mandatory)][AllowEmptyCollection()][AllowEmptyString()][string[]]$DocId,
        [Parameter(Mandatory)][string]$Message
    )
    Set-StrictMode -Version Latest

    $root = [string](Get-DataRoot)
    if (-not (Test-Path -LiteralPath (Join-Path $root 'setup' 'flow.json') -PathType Leaf)) { return }
    $sources = [System.IO.Path]::GetFullPath((Join-Path $root 'sources')).TrimEnd('\', '/')
    # AI_TRIAD_SOURCES_ROOT can point elsewhere; that repository is not this topic's to commit to.
    if ([System.IO.Path]::GetFullPath([string](Get-SourcesDir)).TrimEnd('\', '/') -ne $sources) { return }

    $notSaved = "Save-TopicSourceCommit: '$Message' was saved but not committed in '$sources'"
    try {
        if (-not (Test-Path -LiteralPath (Join-Path $sources '.git'))) {
            Write-Warning "$($notSaved): it is not a git repository."
            return
        }
        $files = @(foreach ($id in @($DocId | Where-Object { $_ } | Select-Object -Unique)) {
                $folder = Join-Path $sources $id
                if (-not (Test-Path -LiteralPath $folder -PathType Container)) { continue }
                Get-ChildItem -LiteralPath $folder -Recurse -File -Force | Where-Object Extension -NE '.tmp' |
                    ForEach-Object { [System.IO.Path]::GetRelativePath($sources, $_.FullName) -replace '\\', '/' }
            })
        if ($files.Count -eq 0) { return }
        foreach ($setting in 'user.name', 'user.email') {
            if ((Invoke-RSTopicGit -Path $sources -Arguments @('config', '--get', $setting)).ExitCode -ne 0) {
                Write-Warning "$($notSaved): git has no user name or email set on this machine."
                return
            }
        }
        # Batches, so many documents at once stay under the command-line length limit.
        for ($at = 0; $at -lt $files.Count; $at += 100) {
            $batch = @($files[$at..([Math]::Min($at + 99, $files.Count - 1))])
            $status = Invoke-RSTopicGit -Path $sources -Arguments (@('status', '--porcelain', '--') + $batch)
            if ($status.ExitCode -eq 0 -and -not "$($status.Output)".Trim()) { continue }
            $run = Invoke-RSTopicGit -Path $sources -Arguments (@('add', '--') + $batch)
            if ($run.ExitCode -eq 0) {
                $run = Invoke-RSTopicGit -Path $sources -Arguments (@('-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-m', $Message, '--') + $batch)
            }
            if ($run.ExitCode -ne 0) { Write-Warning "$($notSaved): $("$($run.Error)".Trim())" }
        }
    }
    catch {
        Write-Warning "$($notSaved): $($_.Exception.Message)"
    }
}
