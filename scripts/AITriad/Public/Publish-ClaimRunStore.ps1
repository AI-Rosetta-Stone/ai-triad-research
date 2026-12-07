# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1271 (TL t/1271#4 item 2): the full run's MERGE into the data repo's claims/v2/<doc>. A document's folder in the data worktree becomes a byte
# copy of the run store's folder; run directories that were there and are not in the store go to the archive, never deleted, and the freeze
# record for the /data-mutation PR is written from what actually changed.

function Get-ClaimFreezeRecordHash {
    # The freeze-record hash of ai-triad-data/.github/scripts/freeze_record_check.py record_hash(): sha256 of the UTF-8 bytes of
    # json.dumps({"removals": R, "targets": T}, separators=(',', ':'), sort_keys=True, ensure_ascii=False), R and T each sorted by (file, id).
    [CmdletBinding()]
    [OutputType([string])]
    param([AllowEmptyCollection()][string[]]$Targets = @(), [AllowEmptyCollection()][string[]]$Removals = @())
    Set-StrictMode -Version Latest
    $q = { param([string]$s) '"' + (($s -replace '\\', '\\') -replace '"', '\"') + '"' }
    $list = { param([string[]]$files) $a = [string[]]@($files); [System.Array]::Sort($a, [System.StringComparer]::Ordinal); '[' + (($a | ForEach-Object { '{"file":' + (& $q $_) + '}' }) -join ',') + ']' }
    $json = '{"removals":' + (& $list $Removals) + ',"targets":' + (& $list $Targets) + '}'
    $sha = [System.Security.Cryptography.SHA256]::Create()
    -join ($sha.ComputeHash([System.Text.UTF8Encoding]::new($false).GetBytes($json)) | ForEach-Object { $_.ToString('x2') })
}

function Publish-ClaimRunStore {
    <#
    .SYNOPSIS
        Makes claims/v2/<doc> in a data worktree equal to the run store's folder for each document (t/1271), moves replaced runs to the archive,
        and writes the freeze record.
    .DESCRIPTION
        Dry run by default (returns the plan; writes nothing). With -Apply, per document:
          - the store's current run must have manifest.checks.passed = true, else the document is skipped with a WARN (a failed run is never published);
          - every file of the store's folder is copied byte for byte (current.json last, so an interrupted publish never points at a missing run);
            a file whose bytes are already identical is left alone and is NOT a freeze target;
          - a run directory in the data worktree that the store does not have (the replaced pilot run) is MOVED to <ArchiveRoot>/<doc>/<run>, outside
            the served repo, and every file of it is a freeze removal. Nothing is deleted.
        The freeze record (-FreezeRecordPath, with -Ticket and -Go) lists the changed files as targets and the moved files as removals, with the record hash
        that .github/scripts/freeze_record_check.py computes, and the sha256 of every written file.
    .PARAMETER StoreRoot
        The run store (one folder per document: current.json and runs/<run_id>/...).
    .PARAMETER DataRoot
        The root of the data repo worktree. Documents go to <DataRoot>/claims/v2/<doc>.
    .PARAMETER ArchiveRoot
        A directory outside the data repo; replaced runs go to <ArchiveRoot>/<doc>/<run_id>.
    .PARAMETER DocId
        Only these documents; default every folder in the store.
    .OUTPUTS
        [pscustomobject] { Applied; Documents (published); Skipped; Targets; Removals; Archived; RecordHash; FileSha256 }
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][string]$StoreRoot,
        [Parameter(Mandatory)][string]$DataRoot,
        [Parameter(Mandatory)][string]$ArchiveRoot,
        [string[]]$DocId,
        [string]$FreezeRecordPath,
        [string]$Ticket,
        [string]$Go,
        [switch]$Apply
    )
    Set-StrictMode -Version Latest
    $claimsRoot = Join-Path (Join-Path $DataRoot 'claims') 'v2'
    Assert-ClaimArchiveRoot -ArchiveRoot $ArchiveRoot -StoreRoot $DataRoot
    if (-not (Test-Path -LiteralPath $StoreRoot -PathType Container)) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Publish the claim run store' -Problem "The store '$StoreRoot' does not exist." -Location 'Publish-ClaimRunStore.ps1' -NextSteps @('Pass the run store the run wrote to'))
    }
    if ($FreezeRecordPath -and (-not $Ticket -or $Go -notmatch '^t/\d+#\d+$')) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Write the freeze record' -Problem "A freeze record needs -Ticket (t/N) and -Go (t/N#M); got '$Ticket' and '$Go'." -Location 'Publish-ClaimRunStore.ps1' -NextSteps @('Pass the ticket and the comment that authorises the write'))
    }
    $docs = if ($DocId) { @($DocId) } else { @(Get-ChildItem -LiteralPath $StoreRoot -Directory | ForEach-Object Name | Sort-Object) }
    $rel = { param([string]$full, [string]$root) ($full.Substring($root.TrimEnd('\', '/').Length).TrimStart('\', '/')) -replace '\\', '/' }
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $hex = { param([byte[]]$b) -join ($sha.ComputeHash($b) | ForEach-Object { $_.ToString('x2') }) }
    $published = [System.Collections.Generic.List[string]]::new(); $skipped = [System.Collections.Generic.List[object]]::new()
    $targets = [System.Collections.Generic.List[string]]::new(); $removals = [System.Collections.Generic.List[string]]::new()
    $archived = [System.Collections.Generic.List[string]]::new(); $fileSha = [ordered]@{}
    foreach ($d in $docs) {
        $src = Join-Path $StoreRoot $d
        $curPath = Join-Path $src 'current.json'
        if (-not (Test-Path -LiteralPath $curPath -PathType Leaf)) { $skipped.Add([pscustomobject]@{ doc = $d; reason = 'no current.json in the store' }); Write-Warning "Publish-ClaimRunStore: $d has no current.json in the store; skipped."; continue }
        $runId = [string](([System.IO.File]::ReadAllText($curPath) | ConvertFrom-Json).run_id)
        $manPath = Join-Path (Join-Path (Join-Path $src 'runs') $runId) 'manifest.json'
        $passed = $false
        if (Test-Path -LiteralPath $manPath -PathType Leaf) { $mf = [System.IO.File]::ReadAllText($manPath) | ConvertFrom-Json; $passed = $mf.PSObject.Properties['checks'] -and $mf.checks.PSObject.Properties['passed'] -and [bool]$mf.checks.passed }
        if (-not $passed) { $skipped.Add([pscustomobject]@{ doc = $d; reason = "run $runId has no passed checks" }); Write-Warning "Publish-ClaimRunStore: $d run $runId did not pass its checks (or has no manifest); skipped, not published."; continue }
        $dest = Join-Path $claimsRoot $d
        $srcRuns = @(Get-ChildItem -LiteralPath (Join-Path $src 'runs') -Directory -ErrorAction SilentlyContinue | ForEach-Object Name)
        # runs in the data worktree that the store does not hold: replaced, archived
        $destRunsDir = Join-Path $dest 'runs'
        foreach ($old in @(Get-ChildItem -LiteralPath $destRunsDir -Directory -ErrorAction SilentlyContinue)) {
            if ($srcRuns -contains $old.Name) { continue }
            $to = Join-Path (Join-Path $ArchiveRoot $d) $old.Name
            if (Test-Path -LiteralPath $to) {
                throw (New-ActionableError -AsErrorRecord -Goal 'Archive a replaced claim run' -Problem "Archive target already exists: $to" -Location 'Publish-ClaimRunStore.ps1' -NextSteps @('Inspect it; nothing is overwritten and nothing was moved for this document'))
            }
            foreach ($f in @(Get-ChildItem -LiteralPath $old.FullName -File -Recurse)) { $removals.Add("claims/v2/$d/" + (& $rel $f.FullName $dest)) }
            $archived.Add("$d/$($old.Name)")
            if ($Apply) { New-Item -ItemType Directory -Force -Path (Split-Path $to -Parent) | Out-Null; Move-Item -LiteralPath $old.FullName -Destination $to }
        }
        # files: runs first, current.json last
        $files = @(Get-ChildItem -LiteralPath $src -File -Recurse | Where-Object { $_.Name -ne 'current.json' -or $_.DirectoryName -ne $src })
        $ordered = @($files | Where-Object { -not ($_.Name -eq 'current.json' -and $_.DirectoryName -eq $src) }) + @($files | Where-Object { $_.Name -eq 'current.json' -and $_.DirectoryName -eq $src }) + @(Get-Item -LiteralPath $curPath)
        $seen = @{}
        foreach ($f in $ordered) {
            if ($seen.ContainsKey($f.FullName)) { continue }; $seen[$f.FullName] = $true
            $relInDoc = & $rel $f.FullName $src
            $to = Join-Path $dest $relInDoc
            $bytes = [System.IO.File]::ReadAllBytes($f.FullName)
            $same = (Test-Path -LiteralPath $to -PathType Leaf) -and ((& $hex ([System.IO.File]::ReadAllBytes($to))) -eq (& $hex $bytes))
            if ($same) { continue }
            $targets.Add("claims/v2/$d/$relInDoc"); $fileSha["claims/v2/$d/$relInDoc"] = & $hex $bytes
            if ($Apply) { New-Item -ItemType Directory -Force -Path (Split-Path $to -Parent) | Out-Null; [System.IO.File]::WriteAllBytes($to, $bytes) }
        }
        $published.Add($d)
    }
    $ord = { param([string[]]$x) $a = [string[]]@($x); [System.Array]::Sort($a, [System.StringComparer]::Ordinal); $a }
    $hash = Get-ClaimFreezeRecordHash -Targets @($targets) -Removals @($removals)
    if ($FreezeRecordPath -and $Apply) {
        $rec = [ordered]@{ ticket = $Ticket; go = $Go; sha256 = $hash
            targets = @(& $ord @($targets) | ForEach-Object { [ordered]@{ file = $_ } })
            removals = @(& $ord @($removals) | ForEach-Object { [ordered]@{ file = $_ } })
            operation = 'Publish-ClaimRunStore: claims/v2/<doc> made a byte copy of the run store folder; replaced runs moved to the archive, none deleted'
            archived = @($archived); file_sha256 = $fileSha }
        $dir = Split-Path $FreezeRecordPath -Parent
        if ($dir) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
        [System.IO.File]::WriteAllText($FreezeRecordPath, (($rec | ConvertTo-Json -Depth 6) -replace "`r`n", "`n") + "`n", [System.Text.UTF8Encoding]::new($false))
    }
    [pscustomobject]@{ Applied = [bool]$Apply; Documents = @($published); Skipped = @($skipped); Targets = @($targets); Removals = @($removals); Archived = @($archived); RecordHash = $hash; FileSha256 = $fileSha }
}
