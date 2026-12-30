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
          - every file of the store's folder except runs/<run_id>/canonical.txt is copied byte for byte (current.json last, so an
            interrupted publish never points at a missing run); canonical.txt is always left out (D-223 / t/2679), under either -Include mode;
            a file whose bytes are already identical is left alone and is NOT a freeze target;
          - a document whose published current.json names a run the store does not hold, or a newer run than the store's current one, is skipped
            with a WARN and nothing of it is written or moved (t/3724): publishing would bring an older version back. -AllowRollback does it anyway;
          - a run directory in the data worktree that the store does not have (the replaced pilot run) is MOVED to <ArchiveRoot>/<doc>/<run>, outside
            the served repo, and every file of it is a freeze removal. Nothing is deleted.
        The freeze record (-FreezeRecordPath, with -Ticket and -Go) lists the changed files as targets and the moved files as removals, with the record hash
        that .github/scripts/freeze_record_check.py computes, and the sha256 of every written file.
    .PARAMETER StoreRoot
        The run store (one folder per document: current.json and runs/<run_id>/...).
    .PARAMETER DataRoot
        The root of the data repo worktree. Documents go to <DataRoot>/claims/v2/<doc>.
        Do not copy the whole data repo (about 3.4 GB) to get one: make a git worktree with operations/devops/New-ScratchDataWorktree.ps1 -Role <role> -Ticket <ticket> -Branch <branch> (it lands under C:/tmp/<role>/<ticket>/data), or read through AI_TRIAD_DATA_ROOT pointed at the shared checkout (t/1839, t/1592).
    .PARAMETER ArchiveRoot
        A directory outside the data repo; replaced runs go to <ArchiveRoot>/<doc>/<run_id>.
    .PARAMETER DocId
        Only these documents; default every folder in the store.
    .PARAMETER Include
        'All' (default) copies every file except runs/<run_id>/canonical.txt. 'InGit' (t/1781) also leaves out the archival kinds: embedding matrices (.npy), enrich call logs and dropped rows,
        raw replies (calls.jsonl), windows.jsonl and dropped.jsonl; the paths are returned in Excluded (data-repo-relative) for the archive step. A file of
        those kinds already in the data worktree under a published run is a removal. Every run that left files out also gets runs/<run>/archived.json
        { archive, archiveSha256, files: [{ path (run-relative), bytes, sha256 }] } (sorted by path), written as a freeze target like any other file.
    .PARAMETER ArchiveRef
        With -Include InGit (required): the archive the left-out files went to, e.g. claims-v2-r5/batch3.tar.gz. Refused with -Include All.
    .PARAMETER ArchiveSha256
        With -Include InGit (required): the sha256 of that archive file, 64 lowercase hex characters. Refused with -Include All.
    .PARAMETER AllowRollback
        Publish even when the published current.json names a run the store does not hold, or a newer one. Each use is logged with a WARN.
    .OUTPUTS
        [pscustomobject] { Applied; Documents (published); Skipped; Targets; Removals; Archived; Excluded; RecordHash; FileSha256 }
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
        [ValidateSet('All', 'InGit')][string]$Include = 'All',
        [string]$ArchiveRef,
        [string]$ArchiveSha256,
        [switch]$AllowRollback,
        [switch]$Apply
    )
    Set-StrictMode -Version Latest
    # t/1781#9: with InGit every run that left files out also gets runs/<run>/archived.json naming the archive they went to, so a manifest that names a
    # left-out file is answered by a file in git, never by silence. The archive ref and the tarball's sha256 are therefore required, and refused otherwise.
    if ($Include -eq 'InGit') {
        if ([string]::IsNullOrWhiteSpace($ArchiveRef) -or $ArchiveSha256 -cnotmatch '^[0-9a-f]{64}\z') {
            throw (New-ActionableError -AsErrorRecord -Goal 'Publish with -Include InGit' -Problem "-Include InGit needs -ArchiveRef (the archive the left-out files went to) and -ArchiveSha256 (64 lowercase hex); got '$ArchiveRef' and '$ArchiveSha256'." -Location 'Publish-ClaimRunStore.ps1' -NextSteps @('Pass the archive name, e.g. claims-v2-r5/batch3.tar.gz, and the sha256 of that file'))
        }
    }
    elseif ($ArchiveRef -or $ArchiveSha256) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Publish the claim run store' -Problem '-ArchiveRef and -ArchiveSha256 only apply with -Include InGit; with -Include All nothing is left out.' -Location 'Publish-ClaimRunStore.ps1' -NextSteps @('Drop -ArchiveRef and -ArchiveSha256, or pass -Include InGit'))
    }
    # t/1781: -Include InGit leaves the archival kinds out of the copy (the TL's ruling, t/1781#5): the embedding matrices (.npy), the enrich call logs and
    # dropped rows, the raw model replies (calls.jsonl), and the extraction windows and drops. The readers' files and every enrich RESULT file stay,
    # so a published manifest never names a missing result file. The left-out paths are returned in Excluded for the archive step.
    $archival = '(^|/)runs/[^/]+/(calls|windows|dropped)\.jsonl$|(^|/)enrich/[^/]+\.npy$|(^|/)enrich/[^/]+\.(calls|dropped)\.[^/]+$'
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
    $excluded = [System.Collections.Generic.List[string]]::new()
    # t/2679 (D-223): canonical.txt is sources-only and is never staged, even with -Include All or when no sources checkout exists.
    # Its data-repo-relative path is returned in Excluded in both modes so the archive step can account for it; a stale public copy is a removal.
    $skip = { param([string]$relInDoc) $relInDoc -match '(^|/)runs/[^/]+/canonical\.txt$' -or ($Include -eq 'InGit' -and $relInDoc -match $archival) }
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
        $srcRunsDir = Join-Path $src 'runs'
        $srcRuns = @(Get-ChildItem -LiteralPath $srcRunsDir -Directory -ErrorAction SilentlyContinue | ForEach-Object Name)
        # t/3724: a run made only in the data repo (D-327's filtered runs) or a newer one must not be undone by an older store.
        $pubCur = Join-Path $dest 'current.json'
        if (Test-Path -LiteralPath $pubCur -PathType Leaf) {
            $pubRun = ''
            try { $pubRun = [string](([System.IO.File]::ReadAllText($pubCur) | ConvertFrom-Json).run_id) }
            catch { Write-Warning "Publish-ClaimRunStore: $d published current.json cannot be read ($($_.Exception.Message))." }
            $why = if (-not $pubRun) { "the published current.json names no run that can be read; the store's run is $runId" }
            elseif ($srcRuns -notcontains $pubRun) { "the published run $pubRun is not in the store, whose run is $runId" }
            elseif ([string]::CompareOrdinal($pubRun, $runId) -gt 0) { "the published run $pubRun is newer than the store's run $runId" }
            if ($why) {
                if (-not $AllowRollback) {
                    $skipped.Add([pscustomobject]@{ doc = $d; reason = $why })
                    Write-Warning "Publish-ClaimRunStore: $d skipped, nothing written: $why. Copy the published run from $(Join-Path $dest 'runs') into the store and point the store at the run you want, or pass -AllowRollback to publish $runId anyway (t/3724)."
                    continue
                }
                Write-Warning "Publish-ClaimRunStore: $d published with -AllowRollback although $why (t/3724)."
            }
        }
        # runs in the data worktree that the store does not hold: replaced, archived AFTER the new runs and current.json are in place
        $destRunsDir = Join-Path $dest 'runs'
        $replaced = @(Get-ChildItem -LiteralPath $destRunsDir -Directory -ErrorAction SilentlyContinue | Where-Object { $srcRuns -notcontains $_.Name })
        # every archive target is checked before anything is written or moved for this document, so "nothing was moved" is true
        foreach ($old in $replaced) {
            $to = Join-Path (Join-Path $ArchiveRoot $d) $old.Name
            if (Test-Path -LiteralPath $to) {
                throw (New-ActionableError -AsErrorRecord -Goal 'Archive a replaced claim run' -Problem "Archive target already exists: $to" -Location 'Publish-ClaimRunStore.ps1' -NextSteps @("Inspect it; nothing is overwritten, and nothing was written or moved for $d"))
            }
        }
        foreach ($old in $replaced) {
            foreach ($f in @(Get-ChildItem -LiteralPath $old.FullName -File -Recurse)) { $removals.Add("claims/v2/$d/" + (& $rel $f.FullName $dest)) }
            $archived.Add("$d/$($old.Name)")
        }
        $everything = @(Get-ChildItem -LiteralPath $src -File -Recurse)
        # t/1781#9: one archived.json per run that left files out (run-relative paths, sorted), built from the store's bytes and written like any other file
        $synthetic = @{}
        if ($Include -eq 'InGit') {
            $byRun = @{}
            foreach ($x in $everything) {
                $rx = & $rel $x.FullName $src
                if (& $skip $rx) { $rn2 = ($rx -split '/')[1]; if (-not $byRun.ContainsKey($rn2)) { $byRun[$rn2] = [System.Collections.Generic.List[object]]::new() }; $byRun[$rn2].Add([pscustomobject]@{ path = $rx.Substring(("runs/$rn2/").Length); bytes = [long]$x.Length; sha256 = (& $hex ([System.IO.File]::ReadAllBytes($x.FullName))) }) }
            }
            foreach ($rn2 in $byRun.Keys) {
                $sorted = [System.Collections.Generic.List[object]]::new($byRun[$rn2])
                $sorted.Sort([System.Comparison[object]]{ param($a, $b) [string]::CompareOrdinal($a.path, $b.path) })
                $obj = [ordered]@{ archive = $ArchiveRef; archiveSha256 = $ArchiveSha256; files = @($sorted | ForEach-Object { [ordered]@{ path = $_.path; bytes = $_.bytes; sha256 = $_.sha256 } }) }
                $synthetic["runs/$rn2/archived.json"] = [System.Text.UTF8Encoding]::new($false).GetBytes((($obj | ConvertTo-Json -Depth 6) -replace "`r`n", "`n") + "`n")
            }
        }
        # a same-named run directory is replaced wholesale: a file in it that the store's run does not have is a removal (git history keeps it)
        $stale = [System.Collections.Generic.List[string]]::new()
        foreach ($rn in $srcRuns) {
            $dr = Join-Path $destRunsDir $rn
            foreach ($f in @(Get-ChildItem -LiteralPath $dr -File -Recurse -ErrorAction SilentlyContinue)) {
                $inRun = & $rel $f.FullName $dr
                if ($synthetic.ContainsKey("runs/$rn/$inRun")) { continue }   # written below, replaced in place
                if ((& $skip "runs/$rn/$inRun") -or -not (Test-Path -LiteralPath (Join-Path (Join-Path $srcRunsDir $rn) $inRun) -PathType Leaf)) { $stale.Add($f.FullName); $removals.Add("claims/v2/$d/" + (& $rel $f.FullName $dest)) }
            }
        }
        # files: every run file first, verified; then the stale files; current.json last; the replaced runs are archived only after it is written
        $all = @($everything | Where-Object { -not (& $skip (& $rel $_.FullName $src)) }) + @($synthetic.Keys | Sort-Object { $_ } | ForEach-Object { [pscustomobject]@{ FullName = (Join-Path $src $_) } })
        foreach ($x in $everything) { $rx = & $rel $x.FullName $src; if (& $skip $rx) { $excluded.Add("claims/v2/$d/$rx") } }
        $isCur = { param($f) (& $rel $f.FullName $src) -eq 'current.json' }
        $ordered = @($all | Where-Object { -not (& $isCur $_) }) + @($all | Where-Object { & $isCur $_ })
        $copied = [System.Collections.Generic.List[object]]::new()
        $flush = {
            foreach ($c in $copied) {
                if ((& $hex ([System.IO.File]::ReadAllBytes($c.To))) -ne $c.Sha) {
                    throw (New-ActionableError -AsErrorRecord -Goal 'Verify a published claim file' -Problem "The copy at $($c.To) does not match its source." -Location 'Publish-ClaimRunStore.ps1' -NextSteps @('Re-run the publish; current.json was not written and nothing was archived'))
                }
            }
            $copied.Clear()
        }
        foreach ($f in $ordered) {
            $relInDoc = & $rel $f.FullName $src
            if ($relInDoc -eq 'current.json') {
                if ($Apply) { & $flush; foreach ($s in $stale) { Remove-Item -LiteralPath $s -Force } }   # the new runs are all in and verified
            }
            $to = Join-Path $dest $relInDoc
            $bytes = if ($synthetic.ContainsKey($relInDoc)) { $synthetic[$relInDoc] } else { [System.IO.File]::ReadAllBytes($f.FullName) }
            if ($null -eq $bytes) { $bytes = [byte[]]::new(0) }   # an empty file's ReadAllBytes unrolls to $null through the if-expression; ComputeHash($null) is an ambiguous overload and WriteAllBytes($null) throws (211 files of the r5 store are empty)
            # E6 perspective_stance is raw-store only (TL p/37#836): the published doc_analysis row has no perspective_stance
            if ($relInDoc -match '(^|/)enrich/doc_analysis\.[0-9a-f]+\.jsonl$') {
                $rows = foreach ($ln in @([System.Text.Encoding]::UTF8.GetString($bytes) -split "`n" | Where-Object { $_.Trim() })) {
                    $o = $ln | ConvertFrom-Json -AsHashtable
                    $null = $o.Remove('perspective_stance'); $o['perspective_stance_published'] = $false
                    $o | ConvertTo-Json -Depth 20 -Compress
                }
                $bytes = [System.Text.UTF8Encoding]::new($false).GetBytes((@($rows) -join "`n") + "`n")
            }
            $sh = & $hex $bytes
            $same = (Test-Path -LiteralPath $to -PathType Leaf) -and ((& $hex ([System.IO.File]::ReadAllBytes($to))) -eq $sh)
            if ($same) { continue }
            $targets.Add("claims/v2/$d/$relInDoc"); $fileSha["claims/v2/$d/$relInDoc"] = $sh
            if ($Apply) { New-Item -ItemType Directory -Force -Path (Split-Path $to -Parent) | Out-Null; [System.IO.File]::WriteAllBytes($to, $bytes); $copied.Add([pscustomobject]@{ To = $to; Sha = $sh }) }
        }
        if ($Apply) {
            & $flush
            foreach ($old in $replaced) {
                $to = Join-Path (Join-Path $ArchiveRoot $d) $old.Name
                New-Item -ItemType Directory -Force -Path (Split-Path $to -Parent) | Out-Null
                Move-Item -LiteralPath $old.FullName -Destination $to
            }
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
    [pscustomobject]@{ Applied = [bool]$Apply; Documents = @($published); Skipped = @($skipped); Targets = @($targets); Removals = @($removals); Archived = @($archived); Excluded = @($excluded); RecordHash = $hash; FileSha256 = $fileSha }
}
