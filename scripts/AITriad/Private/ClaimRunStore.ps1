# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1433 (t/1412 step B): the v2 run store of the claim-extraction reprocessing, amendment 2 (r5.2) B1 to B6. Pure code and file
# writes: no model call. The runner hands it the claims, drops, calls and windows of one document's run; it assigns v2 ids and
# spans, writes claims/v2/<doc_id>/runs/<run_id>/, computes manifest.checks, and moves current.json only for a run that passed.
#
#   Assert-ClaimDocIdV2          the id charset that keeps claim ids parseable (B3)
#   Get-ClaimSpanKey             evidence spans -> "start-end,start-end" (merged, sorted)
#   ConvertTo-ClaimRecordV2      one extractor claim + the segment store -> the B4 record (without ordinal-bearing id)
#   New-ClaimRecordsV2           a document's claims -> ids with ordinals, duplicates split off to the drop list
#   Test-ClaimTraceable          B2: every evidence entry placed, and its text at those offsets hashes to text_sha256
#   Write-ClaimRun               the run directory, manifest, checks, current.json and retention

$script:ClaimRunDocIdPattern = '^[A-Za-z0-9._-]+$'
$script:ClaimRunTraceableMin = 0.95    # B9, stipulated
$script:ClaimRunKeep         = 2       # current plus previous (t/1412#4)

function Get-ClaimSha256Hex {
    # sha256 of a string's UTF-8 bytes, lower-case hex.
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Text)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { -join ($sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($Text)) | ForEach-Object { $_.ToString('x2') }) } finally { $sha.Dispose() }
}

function Assert-ClaimDocIdV2 {
    <#
    .SYNOPSIS
        Refuses a document id that could break a claim id ('@', '#' and ',' separate its parts). TL ruling t/1408#3d.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$DocId)
    if ($DocId -cnotmatch $script:ClaimRunDocIdPattern) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Build a v2 claim id' -Problem "Document id '$DocId' does not match $($script:ClaimRunDocIdPattern); claim ids use '@', '#' and ',' as separators." `
            -Location 'ClaimRunStore.ps1: Assert-ClaimDocIdV2' -NextSteps @('Rename the document by a recorded mapping before the run (never parse around it)'))
    }
}

function Get-ClaimPropositionSha256 {
    # sha256 of the proposition after NFKC normalisation, lower-casing and whitespace collapse (B3; duplicate detection only).
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Proposition)
    $n = $Proposition.Normalize([System.Text.NormalizationForm]::FormKC).ToLowerInvariant()
    $n = ($n -replace '\s+', ' ').Trim()
    Get-ClaimSha256Hex -Text $n
}

function Get-ClaimSpanKey {
    <#
    .SYNOPSIS
        The span_key of a claim (B3): its placed evidence spans as start-end, merged where they touch or overlap, sorted by start,
        joined with ','. A claim with no placed span gets 'unplaced' (it is kept but not traceable).
    .PARAMETER Spans
        Objects with start and end; entries whose start or end is $null are ignored.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([AllowEmptyCollection()][object[]]$Spans = @())
    $placed = @($Spans | Where-Object { $null -ne $_ -and $null -ne $_.start -and $null -ne $_.end } | ForEach-Object { [pscustomobject]@{ s = [long]$_.start; e = [long]$_.end } } | Sort-Object s, e)
    if ($placed.Count -eq 0) { return 'unplaced' }
    $merged = [System.Collections.Generic.List[object]]::new()
    foreach ($p in $placed) {
        if ($merged.Count -gt 0 -and $p.s -le $merged[$merged.Count - 1].e) {
            if ($p.e -gt $merged[$merged.Count - 1].e) { $merged[$merged.Count - 1].e = $p.e }
        }
        else { $merged.Add([pscustomobject]@{ s = $p.s; e = $p.e }) }
    }
    ($merged | ForEach-Object { "$($_.s)-$($_.e)" }) -join ','
}

function ConvertTo-ClaimRecordV2 {
    <#
    .SYNOPSIS
        One extractor claim (proposition, evidence ids, type, speech_act, attribution, unresolved, flags, hard_check_failures, repaired,
        status, window_index) to the B4 record. claim_id is assigned later by New-ClaimRecordsV2, because the ordinal needs the whole document.
    .PARAMETER Segments
        The segment store's segments, with id, text, start and end.
    .PARAMETER Provenance
        Hashtable: run_id, call_id, prompt_name, prompt_sha256, model_requested, model_resolved, runner_commit, taxonomy_version; window_id is read from the claim.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Claim, [Parameter(Mandatory)][string]$DocId, [Parameter(Mandatory)][object[]]$Segments, [hashtable]$Provenance = @{})
    Set-StrictMode -Version Latest
    $byId = @{}; foreach ($s in $Segments) { $byId[[string]$s.id] = $s }
    $evidence = [System.Collections.Generic.List[object]]::new(); $flags = [System.Collections.Generic.List[string]]::new()
    foreach ($f in @($Claim.flags)) { if ($f) { $flags.Add([string]$f) } }
    foreach ($sid in @($Claim.evidence)) {
        $seg = $byId[[string]$sid]
        if ($null -eq $seg) { $evidence.Add([ordered]@{ segment_id = [string]$sid; start = $null; end = $null; text_sha256 = $null }); continue }
        $hasOff = $seg.PSObject.Properties['start'] -and $null -ne $seg.start -and $seg.PSObject.Properties['end'] -and $null -ne $seg.end
        $evidence.Add([ordered]@{ segment_id = [string]$sid; start = $(if ($hasOff) { [long]$seg.start } else { $null }); end = $(if ($hasOff) { [long]$seg.end } else { $null }); text_sha256 = (Get-ClaimSha256Hex -Text ([string]$seg.text)) })
    }
    if (@($evidence | Where-Object { $null -eq $_.start }).Count -gt 0 -and $flags -notcontains 'unplaced_span') { $flags.Add('unplaced_span') }
    $prop = [string]$Claim.proposition
    $windowId = if ($Claim.PSObject.Properties['window_index']) { "w$($Claim.window_index)" } else { $null }
    $prov = [ordered]@{ run_id = $null; window_id = $windowId; call_id = $null; prompt_name = $null; prompt_sha256 = $null; model_requested = $null; model_resolved = $null; runner_commit = $null; taxonomy_version = $null }
    foreach ($k in @($prov.Keys)) { if ($Provenance.ContainsKey($k)) { $prov[$k] = $Provenance[$k] } }
    [pscustomobject][ordered]@{
        claim_id = $null; doc_id = $DocId; proposition = $prop; proposition_sha256 = (Get-ClaimPropositionSha256 -Proposition $prop)
        evidence = @($evidence)
        type = [string]$Claim.type; speech_act = [string]$Claim.speech_act; attribution = [string]$Claim.attribution
        unresolved = @($Claim.unresolved); flags = @($flags); hard_check_failures = @($Claim.hard_check_failures)
        repaired = [bool]$Claim.repaired; status = [string]$Claim.status; judge = $null; provenance = [pscustomobject]$prov
    }
}

function New-ClaimRecordsV2 {
    <#
    .SYNOPSIS
        Assigns claim_id = <doc_id>@<span_key>#<ordinal> to a document's records in extraction order (B3). Two records with the same
        span_key and proposition_sha256 are one claim: the second goes to the drop list with reason 'duplicate'.
    .OUTPUTS
        { Claims; Dropped }
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Records, [Parameter(Mandatory)][string]$DocId)
    Set-StrictMode -Version Latest
    Assert-ClaimDocIdV2 -DocId $DocId
    $ord = @{}; $seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
    $kept = [System.Collections.Generic.List[object]]::new(); $dropped = [System.Collections.Generic.List[object]]::new()
    foreach ($r in $Records) {
        $key = Get-ClaimSpanKey -Spans @($r.evidence)
        if (-not $seen.Add("$key|$($r.proposition_sha256)")) {
            $dropped.Add([pscustomobject][ordered]@{ doc_id = $DocId; window_id = $r.provenance.window_id; call_id = $r.provenance.call_id; proposition = $r.proposition
                raw_evidence = @($r.evidence | ForEach-Object { $_.segment_id }); normalised_evidence = @($r.evidence | ForEach-Object { $_.segment_id }); reason = 'duplicate'; detail = "same span_key $key and proposition" })
            continue
        }
        $n = if ($ord.ContainsKey($key)) { $ord[$key] } else { 0 }
        $ord[$key] = $n + 1
        $r.claim_id = "$DocId@$key#$n"
        $kept.Add($r)
    }
    [pscustomobject]@{ Claims = @($kept); Dropped = @($dropped) }
}

function Test-ClaimTraceable {
    <#
    .SYNOPSIS
        B2: a claim is traceable when every evidence entry has non-null offsets and the text at those offsets hashes to its text_sha256.
    #>
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory)]$Record, [Parameter(Mandatory)][AllowEmptyString()][string]$CanonicalText)
    $ev = @($Record.evidence)
    if ($ev.Count -eq 0) { return $false }
    foreach ($e in $ev) {
        if ($null -eq $e.start -or $null -eq $e.end) { return $false }
        $s = [int]$e.start; $t = [int]$e.end
        if ($s -lt 0 -or $t -le $s -or $t -gt $CanonicalText.Length) { return $false }
        if ((Get-ClaimSha256Hex -Text $CanonicalText.Substring($s, $t - $s)) -cne [string]$e.text_sha256) { return $false }
    }
    $true
}

function ConvertTo-ClaimJsonl {
    # One compact JSON object per line, LF, a trailing newline; '' for an empty list.
    param([AllowEmptyCollection()][object[]]$Items = @())
    if (@($Items).Count -eq 0) { return '' }
    (@($Items | ForEach-Object { $_ | ConvertTo-Json -Depth 12 -Compress }) -join "`n") + "`n"
}

function Move-ClaimRunRetention {
    <#
    .SYNOPSIS
        Keeps at most two run directories per document (the current run and the newest other one) and moves older ones to the archive
        root, outside the served repo (t/1412#4). Never deletes a run. Returns the archived run ids.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$DocDir, [Parameter(Mandatory)][string]$ArchiveRoot, [Parameter(Mandatory)][string]$DocId)
    Set-StrictMode -Version Latest
    $runsDir = Join-Path $DocDir 'runs'
    if (-not (Test-Path -LiteralPath $runsDir -PathType Container)) { return @() }
    $currentId = $null
    $cur = Join-Path $DocDir 'current.json'
    if (Test-Path -LiteralPath $cur -PathType Leaf) { $currentId = [string](([System.IO.File]::ReadAllText($cur) | ConvertFrom-Json).run_id) }
    $dirs = @(Get-ChildItem -LiteralPath $runsDir -Directory | Sort-Object { $_.Name } -Descending)   # run ids sort by time (see New-ClaimRunId)
    $keep = [System.Collections.Generic.List[string]]::new()
    if ($currentId) { $keep.Add($currentId) }
    foreach ($d in $dirs) { if ($keep.Count -ge $script:ClaimRunKeep) { break }; if ($d.Name -ne $currentId) { $keep.Add($d.Name) } }
    $moved = [System.Collections.Generic.List[string]]::new()
    foreach ($d in $dirs) {
        if ($keep -contains $d.Name) { continue }
        $dest = Join-Path (Join-Path $ArchiveRoot $DocId) $d.Name
        if (Test-Path -LiteralPath $dest) {
            throw (New-ActionableError -AsErrorRecord -Goal 'Archive an old claim run' -Problem "Archive target already exists: $dest" -Location 'ClaimRunStore.ps1: Move-ClaimRunRetention' -NextSteps @('Inspect the archive; a run is never overwritten or deleted'))
        }
        New-Item -ItemType Directory -Force -Path (Split-Path $dest -Parent) | Out-Null
        Move-Item -LiteralPath $d.FullName -Destination $dest
        $moved.Add($d.Name)
    }
    @($moved)
}

function Assert-ClaimArchiveRoot {
    <#
    .SYNOPSIS
        The archive for old runs must exist outside the served data repo (TL ruling t/1433#2): a path inside the repo's working tree
        would count toward the 100,000-entry tree cap the retention rule exists to avoid. No default; refuses an empty path and any
        path inside the repo that holds the store (git rev-parse --show-toplevel) or inside the store itself.
    #>
    [CmdletBinding()]
    param([AllowEmptyString()][string]$ArchiveRoot, [Parameter(Mandatory)][string]$StoreRoot)
    if ([string]::IsNullOrWhiteSpace($ArchiveRoot)) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Archive an old claim run' -Problem 'A third run needs an archive for the oldest one, and no -ArchiveRoot was given (it has no default).' -Location 'ClaimRunStore.ps1: Assert-ClaimArchiveRoot' `
            -NextSteps @('Pass -ArchiveRoot, a directory outside the served data repo (decided before the first rerun)', 'Nothing was written; no run is kept as a third and none is deleted'))
    }
    $arch = [System.IO.Path]::GetFullPath($ArchiveRoot).TrimEnd('\', '/')
    $store = [System.IO.Path]::GetFullPath($StoreRoot).TrimEnd('\', '/')
    $inside = { param($child, $parent) $c = $child.Replace('\', '/').TrimEnd('/') + '/'; $p = $parent.Replace('\', '/').TrimEnd('/') + '/'; $c.StartsWith($p, [System.StringComparison]::OrdinalIgnoreCase) }
    $top = $null
    if (Test-Path -LiteralPath $store -PathType Container) { $run = Invoke-AITDataGit -Directory $store -Arguments @('rev-parse', '--show-toplevel'); $top = if ($run.ExitCode -eq 0) { $run.Output | Select-Object -First 1 } }
    if ((& $inside $arch $store) -or ($top -and (& $inside $arch ([string]$top)))) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Archive an old claim run' -Problem "ArchiveRoot '$ArchiveRoot' is inside the served data repo or the store ('$top'); it would count toward the tree cap." -Location 'ClaimRunStore.ps1: Assert-ClaimArchiveRoot' `
            -NextSteps @('Use a directory outside the repository working tree'))
    }
}

function Write-ClaimRun {
    <#
    .SYNOPSIS
        Writes one document's v2 run: runs/<run_id>/{canonical.txt, claims.jsonl, dropped.jsonl, calls.jsonl, windows.jsonl, manifest.json},
        computes manifest.checks and moves current.json to the run only when checks.passed is true. A failed run stays on disk and
        current.json is left where it was (or absent). Then applies the retention rule. Returns the manifest.
    .PARAMETER Hard
        Hard runner faults known to the caller: Aborted (string or $null) and CapHalted ($true when the run stopped on its cap before the
        document was finished). The canonical hash fault is checked here, from the text on disk.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$StoreRoot,
        [Parameter(Mandatory)][string]$DocId,
        [Parameter(Mandatory)][string]$RunId,
        [Parameter(Mandatory)][AllowEmptyString()][string]$CanonicalText,
        [Parameter(Mandatory)][string]$CanonicalSha256,
        [AllowEmptyCollection()][object[]]$Claims = @(),
        [AllowEmptyCollection()][object[]]$Dropped = @(),
        [AllowEmptyCollection()][object[]]$Calls = @(),
        [AllowEmptyCollection()][object[]]$Windows = @(),
        [hashtable]$Manifest = @{},
        [string]$Aborted,
        [switch]$CapHalted,
        [string]$ArchiveRoot,
        # D-40: 0.10 or 1.0, recorded top level. Audit { n, accepted, wilson_lower, passed } (B8.4); forced to $null when judge_rate is 1.0.
        [Parameter(Mandatory)][double]$JudgeRate,
        [hashtable]$Audit,
        [bool]$StanceShipped = $false,
        # t/2039: $null skips the sources-layout copy; unbound = the configured sources checkout when StoreRoot is in the live data root.
        [AllowNull()][AllowEmptyString()][string]$SourcesRoot
    )
    Set-StrictMode -Version Latest
    Assert-ClaimDocIdV2 -DocId $DocId
    if ($JudgeRate -ne 1.0 -and $JudgeRate -ne 0.10) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Write a claim run' -Problem "judge_rate $JudgeRate is not 0.10 or 1.0 (D-40)." -Location 'ClaimRunStore.ps1: Write-ClaimRun' -NextSteps @('Use 0.10 or 1.0'))
    }
    if ($RunId -cnotmatch '^[A-Za-z0-9._-]+$') {
        throw (New-ActionableError -AsErrorRecord -Goal 'Write a claim run' -Problem "Run id '$RunId' is not a plain file name." -Location 'ClaimRunStore.ps1: Write-ClaimRun' -NextSteps @('Use New-ClaimRunId'))
    }
    $docDir = Join-Path (Join-Path $StoreRoot $DocId) '.'
    $docDir = [System.IO.Path]::GetFullPath($docDir)
    $runDir = Join-Path (Join-Path $docDir 'runs') $RunId
    if (Test-Path -LiteralPath $runDir) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Write a claim run' -Problem "Run directory already exists: $runDir (a run is immutable)." -Location 'ClaimRunStore.ps1: Write-ClaimRun' -NextSteps @('Use a new run id'))
    }
    # Retention keeps two runs; writing a third needs a valid archive for the oldest. Checked BEFORE anything is written.
    $existingRuns = @(Get-ChildItem -LiteralPath (Join-Path $docDir 'runs') -Directory -ErrorAction SilentlyContinue).Count
    if ($existingRuns -ge $script:ClaimRunKeep) { Assert-ClaimArchiveRoot -ArchiveRoot $ArchiveRoot -StoreRoot $StoreRoot }
    elseif ($ArchiveRoot) { Assert-ClaimArchiveRoot -ArchiveRoot $ArchiveRoot -StoreRoot $StoreRoot }

    # Hard faults and the traceable rate (B6).
    $hashOk = (Get-ClaimSha256Hex -Text $CanonicalText) -ceq $CanonicalSha256
    $faults = [System.Collections.Generic.List[string]]::new()
    if ($Aborted) { $faults.Add("aborted: $Aborted") }
    if (-not $hashOk) { $faults.Add('canonical_sha256 hash check failed') }
    if ($CapHalted) { $faults.Add('halted on the cap before the document was finished') }
    # t/2718 (D-228 b): the claims of one run may reproduce at most 0.50 of the document; an over-cap run is trimmed (whole claims, WARN), not refused.
    $Claims = @((Invoke-ClaimCoverageTrim -DocumentText $CanonicalText -Claims @($Claims) -DocId $DocId).Kept)
    $nTrace = 0; foreach ($c in $Claims) { if (Test-ClaimTraceable -Record $c -CanonicalText $CanonicalText) { $nTrace++ } }
    $rate = if (@($Claims).Count -gt 0) { [Math]::Round($nTrace / @($Claims).Count, 6) } else { 1.0 }
    $passed = ($rate -ge $script:ClaimRunTraceableMin) -and ($faults.Count -eq 0)

    New-Item -ItemType Directory -Force -Path $runDir | Out-Null
    # t/2039 (D-146 D): canonical.txt also goes to the sources layout (<sources>/<doc>/derived/<run>/) when the live store has a sources
    # checkout holding the document. The run-dir copy stays until the data move (t/2019 plan E); then drop it via ClaimCanonicalKeepRunDirCopy.
    $srcRoot = if ($PSBoundParameters.ContainsKey('SourcesRoot')) { $SourcesRoot } else { Get-ClaimCanonicalSourcesRoot -ForPath $StoreRoot }
    if ($srcRoot) { $null = Write-ClaimCanonicalToSources -DocId $DocId -RunId $RunId -Text $CanonicalText -SourcesRoot $srcRoot }
    if ($script:ClaimCanonicalKeepRunDirCopy -or -not $srcRoot) {
        Write-Utf8NoBom -Path (Join-Path $runDir 'canonical.txt') -Value $CanonicalText -NoNewline
    }
    Write-Utf8NoBom -Path (Join-Path $runDir 'claims.jsonl') -Value (ConvertTo-ClaimJsonl $Claims) -NoNewline
    Write-Utf8NoBom -Path (Join-Path $runDir 'dropped.jsonl') -Value (ConvertTo-ClaimJsonl $Dropped) -NoNewline
    Write-Utf8NoBom -Path (Join-Path $runDir 'calls.jsonl') -Value (ConvertTo-ClaimJsonl $Calls) -NoNewline
    Write-Utf8NoBom -Path (Join-Path $runDir 'windows.jsonl') -Value (ConvertTo-ClaimJsonl $Windows) -NoNewline

    $m = [ordered]@{ run_id = $RunId; doc_id = $DocId; snapshot_sha256 = $null; canonical_sha256 = $CanonicalSha256; content_sha256 = $null; sample_hash = $null; config_sha256 = $null
        spec_version = 'r5.2'; caps = [ordered]@{ usd = $null; calls = $null }; spend = [ordered]@{ usd = 0; calls = 0 }; ledger_ticket = $null
        started_at = $null; finished_at = $null; aborted = $null; enrich_current = [ordered]@{}; judge_rate = $JudgeRate; audit = $null; stance_shipped = $StanceShipped; checks = $null }
    foreach ($k in @($Manifest.Keys)) { $m[$k] = $Manifest[$k] }
    $m['run_id'] = $RunId; $m['doc_id'] = $DocId; $m['canonical_sha256'] = $CanonicalSha256
    $m['aborted'] = if ($Aborted) { $Aborted } else { $null }
    if (-not $m['finished_at']) { $m['finished_at'] = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ') }
    $m['judge_rate'] = $JudgeRate; $m['stance_shipped'] = $StanceShipped
    $m['audit'] = if ($JudgeRate -eq 1.0 -or $null -eq $Audit) { $null } else { [ordered]@{ n = $Audit['n']; accepted = $Audit['accepted']; wilson_lower = $Audit['wilson_lower']; passed = $Audit['passed'] } }
    $m['checks'] = [ordered]@{ traceable_rate = $rate; passed = $passed }
    $m['claims'] = @($Claims).Count; $m['traceable_claims'] = $nTrace
    if ($faults.Count -gt 0) { $m['faults'] = @($faults) }
    Write-Utf8NoBom -Path (Join-Path $runDir 'manifest.json') -Value ($m | ConvertTo-Json -Depth 12)

    if ($passed) {
        # Only a passed run becomes current. The pointer is written whole, then the old run is retained or archived.
        Write-Utf8NoBom -Path (Join-Path $docDir 'current.json') -Value ([ordered]@{ run_id = $RunId } | ConvertTo-Json)
    }
    else { Write-Warning "Write-ClaimRun: $DocId run $RunId did not pass its checks (traceable_rate $rate; $(if ($faults.Count) { $faults -join '; ' } else { 'no hard fault' })); written, NOT made current." }
    $archived = @(Move-ClaimRunRetention -DocDir $docDir -ArchiveRoot $ArchiveRoot -DocId $DocId)
    if ($archived.Count -gt 0) { Write-Verbose "Write-ClaimRun: archived $($archived -join ', ') for $DocId to $ArchiveRoot" }
    [pscustomobject]$m
}

function New-ClaimRunId {
    # A time-sortable run id: UTC yyyyMMddTHHmmssZ plus 6 hex of randomness. Sorting names sorts by time.
    [CmdletBinding()]
    [OutputType([string])]
    param([datetime]$Now = [DateTime]::UtcNow)
    '{0}-{1}' -f $Now.ToUniversalTime().ToString('yyyyMMddTHHmmssZ'), ([guid]::NewGuid().ToString('N').Substring(0, 6))
}
