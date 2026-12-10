# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1799: checks that every published claim run traces to a snapshot in the sources repo. The runner records the hash of the snapshot FILE it read
# (snapshot_sha256: the raw bytes of the working-tree file, so the BOM is in it and the line endings are the checkout's: CRLF under autocrlf).
# This verifier hashes the sources repo's committed blob and accepts the recorded value when it equals the blob's LF form or its CRLF form, BOM kept.

function Get-SnapshotBlobSha256 {
    # sha256 of the bytes as git commits them: CRLF folded to LF, the BOM kept. Checkout-independent (t/1799).
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][AllowEmptyCollection()][byte[]]$Bytes, [ValidateSet('LF', 'CRLF')][string]$LineEnding = 'LF')
    Set-StrictMode -Version Latest
    $ms = [System.IO.MemoryStream]::new()
    for ($i = 0; $i -lt $Bytes.Length; $i++) {
        $b = $Bytes[$i]
        if ($b -eq 13 -and $i + 1 -lt $Bytes.Length -and $Bytes[$i + 1] -eq 10) { continue }   # CR of a CRLF: the LF that follows is written next
        if ($b -eq 10 -and $LineEnding -eq 'CRLF') { $ms.WriteByte(13) }
        $ms.WriteByte($b)
    }
    $sha = [System.Security.Cryptography.SHA256]::Create()
    -join ($sha.ComputeHash($ms.ToArray()) | ForEach-Object { $_.ToString('x2') })
}

function Test-ClaimSnapshotTrace {
    <#
    .SYNOPSIS
        Verifies that each published claim run's snapshot_sha256 matches the document's snapshot.md in the sources repo (t/1799). Read-only.
    .DESCRIPTION
        For every claims/v2/<doc> at -DataRef of the data repo it reads current.json and the current run's manifest.json, then the blob
        <doc>/snapshot.md at -SourcesRef of the sources repo, and hashes it as LF and as CRLF with the BOM kept. The recorded snapshot_sha256 must equal
        one of the two (which one depends on the runner's checkout line endings). Nothing is written, in either repo.
    .PARAMETER DataRepo
        The ai-triad-data checkout.
    .PARAMETER SourcesRepo
        The ai-triad-sources checkout.
    .PARAMETER DataRef
        The data repo ref to read (default origin/main).
    .PARAMETER SourcesRef
        The sources repo ref to read (default origin/main).
    .PARAMETER DocId
        Only these documents; default every claims/v2 document.
    .OUTPUTS
        { Documents; Matched; ByForm (hash of Lf / Crlf counts); Unmatched[] { DocId; Recorded; Reason } }.
    .EXAMPLE
        Test-ClaimSnapshotTrace -DataRepo C:/Users/me/repos/ai-triad-data -SourcesRepo C:/Users/me/repos/ai-triad-sources
    .LINK
        Show-AITriadHelp
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][string]$DataRepo,
        [Parameter(Mandatory)][string]$SourcesRepo,
        [string]$DataRef = 'origin/main',
        [string]$SourcesRef = 'origin/main',
        [string[]]$DocId
    )
    Set-StrictMode -Version Latest
    $fail = { param($goal, $problem, $next) throw (New-ActionableError -AsErrorRecord -Goal $goal -Problem $problem -Location 'Test-ClaimSnapshotTrace' -NextSteps $next) }
    foreach ($r in $DataRepo, $SourcesRepo) { if (-not (Test-Path -LiteralPath $r -PathType Container)) { & $fail 'Read a repo' "No folder at $r." @('Pass the repo checkouts') } }
    # git output is read as raw bytes through a temp file: PowerShell's pipeline would decode a blob as text and change its bytes.
    $gitBytes = {
        param([string]$Repo, [string[]]$GitArgs)
        $tmp = [System.IO.Path]::GetTempFileName()
        try {
            $p = Start-Process -FilePath 'git' -ArgumentList (@('-C', $Repo) + $GitArgs) -NoNewWindow -Wait -PassThru -RedirectStandardOutput $tmp -RedirectStandardError ([System.IO.Path]::GetTempFileName())
            if ($p.ExitCode -ne 0) { return $null }
            , [System.IO.File]::ReadAllBytes($tmp)
        }
        finally { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
    }
    $text = { param($b) if ($null -eq $b) { $null } else { [System.Text.Encoding]::UTF8.GetString($b) } }
    $listing = & $text (& $gitBytes $DataRepo @('ls-tree', '--name-only', "$DataRef`:claims/v2"))
    if ($null -eq $listing) { & $fail 'List the published documents' "git could not list claims/v2 at $DataRef in $DataRepo." @('Check -DataRepo and -DataRef (fetch first)') }
    $docs = @($listing -split "`n" | Where-Object { $_.Trim() } | ForEach-Object { $_.Trim() })
    if ($DocId) { $docs = @($docs | Where-Object { $_ -in $DocId }) }
    $by = [ordered]@{ Lf = 0; Crlf = 0 }; $bad = [System.Collections.Generic.List[object]]::new(); $matched = 0
    foreach ($d in $docs) {
        $cur = & $text (& $gitBytes $DataRepo @('show', "$DataRef`:claims/v2/$d/current.json"))
        if (-not $cur) { $bad.Add([pscustomobject]@{ DocId = $d; Recorded = $null; Reason = 'no current.json' }); continue }
        $rid = [string]($cur | ConvertFrom-Json).run_id
        $man = & $text (& $gitBytes $DataRepo @('show', "$DataRef`:claims/v2/$d/runs/$rid/manifest.json"))
        $want = if ($man) { $m = $man | ConvertFrom-Json; if ($m.PSObject.Properties['snapshot_sha256']) { [string]$m.snapshot_sha256 } else { '' } } else { '' }
        if (-not $want) { $bad.Add([pscustomobject]@{ DocId = $d; Recorded = $null; Reason = 'the manifest records no snapshot_sha256' }); continue }
        $blob = & $gitBytes $SourcesRepo @('show', "$SourcesRef`:$d/snapshot.md")
        if ($null -eq $blob) { $bad.Add([pscustomobject]@{ DocId = $d; Recorded = $want; Reason = "no $d/snapshot.md at $SourcesRef in the sources repo" }); continue }
        $form = foreach ($le in 'LF', 'CRLF') { if ((Get-SnapshotBlobSha256 -Bytes $blob -LineEnding $le) -ceq $want) { $le; break } }
        if ($form) { $matched++; if ($form -eq 'LF') { $by.Lf++ } else { $by.Crlf++ } }
        else { $bad.Add([pscustomobject]@{ DocId = $d; Recorded = $want; Reason = 'matches neither the LF nor the CRLF form of the blob (BOM kept)' }) }
    }
    if ($bad.Count -gt 0) { Write-Warning "Test-ClaimSnapshotTrace: $($bad.Count) of $($docs.Count) documents do not trace to the sources repo at $SourcesRef." }
    [pscustomobject]@{ Documents = $docs.Count; Matched = $matched; ByForm = [pscustomobject]$by; Unmatched = @($bad) }
}
