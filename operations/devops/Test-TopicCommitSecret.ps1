#requires -Version 7.4
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
    Scans every commit about to be pushed for keys and passwords (t/3519).
.DESCRIPTION
    Test-RSTopicChange reads only the files on disk, so a key that was committed and later removed
    passes it and would still be pushed. This writes each file version added or changed by each commit
    in the range, plus each commit message, into a new folder under the user's local application data
    (never a world-writable temp folder; removed afterwards) and runs the platform's own Test-RSTopicSecret on it. Reads git objects only; changes nothing in the repository.
    Never prints a matched value. Exit 0 = clean, 1 = findings, 2 = the scan could not run.
    Not scanned: file, branch and tag names; author names and addresses; text inside compressed files.
.PARAMETER Path
    The git folder to scan (a working copy or a bare/mirror clone).
.PARAMETER Base
    Commit GitHub already has. Omit for a first push: every commit reachable from main is scanned.
.PARAMETER AllHistory
    Scan every commit reachable from any ref, and annotated tag messages. For the check before a
    repository goes public (t/2182): run it on a fresh `git clone --mirror` of the GitHub repository, so
    that branches and pull request refs that exist only there are included.
.PARAMETER Module
    RosettaStone.psd1 to scan with. Default: the one in this checkout.
.EXAMPLE
    ./Test-TopicCommitSecret.ps1 -Path $topic -Base (git -C $topic rev-parse origin/main)
.EXAMPLE
    ./Test-TopicCommitSecret.ps1 -Path ./energy-policy-data.git -AllHistory
#>
[CmdletBinding(DefaultParameterSetName = 'Push')]
param(
    [Parameter(Mandatory)][string]$Path,
    [Parameter(ParameterSetName = 'Push')][string]$Base,
    [Parameter(Mandatory, ParameterSetName = 'All')][switch]$AllHistory,
    [string]$Module = (Join-Path $PSScriptRoot '..' '..' 'scripts' 'RosettaStone' 'RosettaStone.psd1')
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$out = Join-Path ([Environment]::GetFolderPath('LocalApplicationData', 'Create')) "ai-triad-commit-scan-$([guid]::NewGuid().ToString('N'))"
$code = 2
try {
    Import-Module $Module -Force
    $out = (New-Item -ItemType Directory -Path $out).FullName
    $git = @('--no-replace-objects', '-C', $Path)
    if ((git @git rev-parse --is-shallow-repository) -ne 'false') { throw 'This is a shallow clone, so older commits are missing. Use a full clone.' }
    $range = if ($AllHistory) { '--all' } elseif ($Base) { "$Base..refs/heads/main" } else { 'refs/heads/main' }
    $commits = @(git @git rev-list $range)
    if ($AllHistory -and $commits.Count -eq 0) { throw 'No commits found.' }
    $binary = '.pdf', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tif', '.tiff', '.ico', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.zip'
    $seen = @{}
    $source = @{}
    $n = 0
    foreach ($commit in $commits) {
        $short = $commit.Substring(0, 9)
        $message = Join-Path $out "$((++$n)).md"
        git @git cat-file commit $commit > $message
        $source["$n.md"] = "commit $short message"

        # -m: each parent of a merge; --root: the first commit; -z: paths are not quoted.
        $fields = @(((git @git diff-tree -r -m --root --no-renames --no-commit-id -z $commit) -join "`n").Split([char]0) | Where-Object { $_ })
        for ($i = 0; $i -lt $fields.Count; $i += 2) {
            $meta = $fields[$i].Split(' ')
            $mode = $meta[1]; $oid = $meta[3]; $name = $fields[$i + 1]
            if ($meta[4] -eq 'D') { continue }
            if ($mode -eq '160000') { throw "Commit $short adds a submodule ($name); its content cannot be scanned." }
            # The scanner picks files by extension: it skips a text type it does not list (.jsonl) without rg, and does not flag
            # one that is too large to scan. It reads and flags every file with NO extension, so only binary types keep theirs.
            $extension = [System.IO.Path]::GetExtension($name).ToLowerInvariant()
            if ($extension -notin $binary) { $extension = '' }
            $key = "$oid|$extension"
            if ($seen.ContainsKey($key)) { continue }
            $seen[$key] = $true
            # Own file name: nothing from the repository decides where a file lands.
            $folder = New-Item -ItemType Directory -Path (Join-Path $out "$((++$n))")
            $file = "f$extension"
            git @git cat-file blob $oid > (Join-Path $folder.FullName $file)
            $source["$n/$file"] = "commit $short $name"
        }
    }

    if ($AllHistory) {
        foreach ($tag in @(git @git for-each-ref '--format=%(objecttype) %(objectname) %(refname)' refs/tags)) {
            $type, $oid, $ref = $tag -split ' ', 3
            # An annotated tag has its own message, and may point at another tag.
            while ($type -eq 'tag') {
                $message = Join-Path $out "$((++$n)).md"
                git @git cat-file tag $oid > $message
                $source["$n.md"] = "tag $ref message"
                $oid = ((Get-Content -LiteralPath $message -TotalCount 1) -split ' ')[1]
                $type = git @git cat-file -t $oid
            }
            if ($type -ne 'commit') { throw "Tag $ref points at a $type, which this scan does not read." }
        }
    }

    # The scanner runs rg, which exits 1 for "no match"; with the preference on, that reads as a failed scan.
    $PSNativeCommandUseErrorActionPreference = $false
    $result = Test-RSTopicSecret -Path $out
    Write-Host "Scanned $($commits.Count) commit(s), $($seen.Count) file version(s) and their messages in $Path ($range)."
    foreach ($finding in $result.Findings) {
        $where, $line = $finding.Path -split ':(?=\d+$)', 2
        Write-Host "FINDING $($finding.Code): $($source[$where])$(if ($line) { ", line $line" })"
    }
    $code = if ($result.Passed) { 0 } else { 1 }
    Write-Host $(if ($result.Passed) { 'PASS: no keys or passwords found.' } else { "FAIL: $(@($result.Findings).Count) finding(s). Do not push." })
}
catch {
    Write-Warning "Commit secret scan could not run for '$Path': $($_.Exception.Message) Do not push; fix this and run it again."
}
finally {
    if (Test-Path -LiteralPath $out) { Remove-Item -LiteralPath $out -Recurse -Force }
}
exit $code
