# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
    Scheduled drift check for the fleet's shared DATA checkouts (t/4005): ai-triad-data and
    ai-triad-sources. check-shared-drift.ps1 covers only the CODE checkout; this is the
    data-side equivalent, surfaced by the t/4001 surviving vector (63 uncommitted ingested
    sources sat ~3 weeks, found only by chance, p/210#70). Run hourly by shared-folder-alerts.ps1 (t/3531).
.DESCRIPTION
    DETECTION ONLY. Never commits, deletes, stashes, or syncs anything in either checkout.

    Per checkout:
      - `git fetch` (a failed or timed-out fetch sets Alarm=$true and QueryError, and the check goes
        on against the last-known origin/main; t/2965);
      - uncommitted paths that no longer exist are listed in MissingPaths and alarm;
      - `git status --porcelain -z` (NUL-separated, rename-aware) to split tracked-modified
        vs untracked paths;
      - the OLDEST mtime among those paths, read via the `\\?\` long-path prefix (t/4005: one
        ingested filename in ai-triad-sources exceeds 260 characters — a plain
        [System.IO.File]::GetLastWriteTimeUtc without the prefix throws PathTooLongException
        on that file, which would otherwise look exactly like "no uncommitted work" if the
        exception were swallowed the wrong way);
      - ahead/behind counts, and (when behind) the incoming path set;
      - the pure verdict, Get-DataCheckoutDriftVerdict (DataCheckoutDriftVerdict.ps1).

    Fail-safe: an unreadable repo path, or a `git`/fetch failure for a checkout, sets
    Alarm=$true and QueryError on that checkout's result — "could not check" is never read as
    "clean." Each checkout's work is in its own try/catch so one checkout's failure can never
    suppress or skip the other's result.

    Exit code is always 0 (the agent reads the returned object, same contract as
    check-shared-drift.ps1); this script itself takes no action beyond reporting.
.PARAMETER Checkouts
    Hashtable of Name -> absolute repo path. Defaults to the two fleet-standard data checkouts.
.PARAMETER AgeThresholdHours
    Passed through to Get-DataCheckoutDriftVerdict. Default 24.
.PARAMETER Now
    Wall-clock reference for age computation, in UTC. Defaults to the real UTC now; override in
    tests. MUST be UTC: the mtime side (GetLastWriteTimeUtc above) is already UTC, and comparing
    a local-time $Now against it produces a timezone-offset-sized error in AgeHours -- e.g. EDT
    (UTC-4) read AgeHours as -3.49 on a file modified moments ago, because local-time "now" is
    ~4h behind UTC "now" while the mtime it's diffed against is already in UTC (t/4060, p/648#98).
.PARAMETER ProtectedPaths
    Passed through to Get-DataCheckoutDriftVerdict (t/4056). Hashtable of repo-relative-path
    -> owner name, data rather than code so more entries can be added without touching either
    script. Default: the one entry known today, `taxonomy/Origin/pov-tag-proposals.json` ->
    'Computational Linguist' (t/4052 reviews land as an uncommitted edit until CL's step-4
    run, t/3962#15, SO e/270#2). A hit forces Alarm=$true and sync-blocked regardless of the
    ordinary intersection/staleness/divergence result -- the sync procedure
    (docs/shared-tree-divergence.md) must refuse to sync/restore/reset while any
    ProtectedWip entry is present, even when that path's diff against origin/main is empty.
#>

param(
    [hashtable]$Checkouts = [ordered]@{
        'ai-triad-data'    = 'C:\Users\jsnov\repos\ai-triad-data'
        'ai-triad-sources' = 'C:\Users\jsnov\repos\ai-triad-sources'
    },
    [double]$AgeThresholdHours = 24,
    [datetime]$Now = (Get-Date).ToUniversalTime(),
    [hashtable]$ProtectedPaths = @{ 'taxonomy/Origin/pov-tag-proposals.json' = 'Computational Linguist' }
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Continue'

$verdictScript = Join-Path $PSScriptRoot 'DataCheckoutDriftVerdict.ps1'
if (Test-Path $verdictScript) { . $verdictScript }

function Invoke-GitBounded {
    # Line-based output (rev-list counts, diff --name-only). NOT used for `status -z`, whose NUL separators need the raw bytes. t/2965: returns
    # { Lines; Failure } so that a failed or timed-out call is told apart from a call that printed nothing.
    param([string[]]$GitArgs, [int]$TimeoutMs = 20000)
    $r = Invoke-GitRawBytes -GitArgs $GitArgs -TimeoutMs $TimeoutMs
    $lines = if ($r.Failure) { @() } else { @([System.Text.Encoding]::UTF8.GetString($r.Bytes) -split "`r?`n" | Where-Object { $_ }) }
    [PSCustomObject]@{ Lines = $lines; Failure = $r.Failure }
}

function Invoke-GitRawBytes {
    # t/4005 live-fire finding: capturing a native command's stdout through PowerShell's normal
    # pipeline (`& git ...`, Start-Job + Receive-Job) runs it through the console's TEXT
    # encoding layer, which does not preserve embedded NUL bytes — confirmed empirically: a
    # `status --porcelain -z` entry's NUL separators came back as mangled multi-byte garbage,
    # splicing two filenames together. `-z` exists specifically to make filenames with spaces or
    # special characters unambiguous (same reasoning as check-shared-drift.ps1's t/3634 fix); a
    # capture layer that corrupts the separator defeats the entire point of asking for it.
    # Fix: run git via System.Diagnostics.Process directly and copy RAW BYTES off
    # StandardOutput.BaseStream, bypassing PowerShell's string conversion entirely until this
    # function's own caller explicitly UTF8-decodes the bytes.
    #
    # Returns a WRAPPER object { Bytes; Failure }, never a raw byte[] — a SECOND
    # live-fire bug (t/4005): a clean checkout (zero uncommitted files) makes git print ZERO
    # bytes, and `return $ms.ToArray()` on an EMPTY array COLLAPSES TO $null across the
    # function-return boundary (the same "empty array -> $null" gotcha documented in
    # DriftDedupVerdict.ps1), making the caller's `$null -eq $result` check indistinguishable
    # from a REAL failure — "nothing uncommitted" was reading as "the query failed." Matches
    # check-shared-drift.ps1's Invoke-Gh, which wraps for the identical reason.
    param([string[]]$GitArgs, [int]$TimeoutMs = 20000)
    $proc = $null
    try {
        $psi = [System.Diagnostics.ProcessStartInfo]::new()
        $psi.FileName = 'git'
        foreach ($a in $GitArgs) { $psi.ArgumentList.Add($a) }
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        $proc = [System.Diagnostics.Process]::Start($psi)
        $ms = [System.IO.MemoryStream]::new()
        $copyTask = $proc.StandardOutput.BaseStream.CopyToAsync($ms)
        $errTask = $proc.StandardError.ReadToEndAsync()   # drained, or a chatty git blocks on a full pipe
        $exited = $proc.WaitForExit($TimeoutMs)
        if (-not $exited) {
            try { $proc.Kill($true) } catch { }
            return [PSCustomObject]@{ Bytes = $null; Failure = "timed out after $([int]($TimeoutMs / 1000)) s" }
        }
        # PowerShell gotcha guard (found live-fire, t/4005): Task.Wait(int) RETURNS A BOOL
        # (did it complete within the timeout) — an unassigned/unsuppressed expression
        # statement emits its result to the function's OUTPUT stream, which then gets
        # flattened together with the byte[] from `return $ms.ToArray()` into one combined
        # collection: the caller's "byte array" silently gained a leading literal "True"
        # element, corrupting every downstream offset. Must assign-away, not just call.
        $null = $copyTask.Wait([int]$TimeoutMs)
        if ($proc.ExitCode -ne 0) {
            $said = if ($errTask.Wait(5000)) { ($errTask.Result -split "`r?`n" | Where-Object { $_ } | Select-Object -First 1) } else { '' }
            return [PSCustomObject]@{ Bytes = $null; Failure = "failed (exit $($proc.ExitCode)): $said" }
        }
        return [PSCustomObject]@{ Bytes = [byte[]]$ms.ToArray(); Failure = $null }
    } catch {
        return [PSCustomObject]@{ Bytes = $null; Failure = "could not run: $($_.Exception.Message)" }
    } finally {
        if ($proc) { try { $proc.Dispose() } catch { } }
    }
}

function ConvertFrom-PorcelainZ {
    # `git status --porcelain -z` entries: "XY PATH\0", except rename/copy (X or Y = R or C),
    # which is "XY ORIG_PATH\0PATH\0" — the destination path is a SEPARATE following token, not
    # part of the same one. Walk tokens by index so a rename consumes two tokens, never one.
    # Takes the RAW BYTES from Invoke-GitRawBytes (never a PowerShell-captured string — see that
    # function's comment for why) and decodes as UTF8 here, once, in one place.
    param([byte[]]$RawBytes)
    if ($null -eq $RawBytes -or $RawBytes.Length -eq 0) { return @() }
    $text = [System.Text.Encoding]::UTF8.GetString($RawBytes)
    $tokens = @(($text -split "`0") | Where-Object { $_ -ne '' })
    $entries = [System.Collections.Generic.List[object]]::new()
    $i = 0
    while ($i -lt $tokens.Count) {
        $tok = $tokens[$i]
        if ($tok.Length -lt 3) { $i++; continue }
        $xy = $tok.Substring(0, 2)
        $isRenameOrCopy = ($xy[0] -eq 'R' -or $xy[0] -eq 'C' -or $xy[1] -eq 'R' -or $xy[1] -eq 'C')
        if ($isRenameOrCopy -and ($i + 1) -lt $tokens.Count) {
            $destPath = $tokens[$i + 1]
            $entries.Add([PSCustomObject]@{ Status = $xy; Path = $destPath })
            $i += 2
            continue
        }
        $path = $tok.Substring(3)
        $entries.Add([PSCustomObject]@{ Status = $xy; Path = $path })
        $i++
    }
    return @($entries)
}

function Get-FileMtimeLongPath {
    # t/4005: always use the \\?\ prefix ON WINDOWS, not just when a path happens to look long
    # -- the one known offender (an ingested filename > 260 chars in ai-triad-sources) is
    # exactly the file that would otherwise throw, and prefixing unconditionally removes any
    # length-guessing bug as a class rather than special-casing "long enough to worry about."
    # t/4060: that prefix is WINDOWS-ONLY long-path syntax. On Linux CI (ubuntu-latest,
    # test-powershell), prepending it to a real path makes GetLastWriteTimeUtc silently return
    # the Win32 FILETIME epoch (1601-01-01, ~425 years before "now") instead of throwing --
    # .NET documents that behavior for a path it can't resolve, so the try/catch below never
    # fires and the bogus epoch value flows straight through as a real mtime. Caught by the
    # t/4060 Pester case, the first test to run this function (not just the pure predicate) on
    # Linux CI. Only Windows needs or understands the \\?\ prefix.
    param([string]$FullPath)
    try {
        # t/2965: a path that is not there gets NO mtime; GetLastWriteTimeUtc would answer 1601 for it.
        if (-not (Test-Path -LiteralPath $FullPath)) { return $null }
        $p = $FullPath
        if ($IsWindows -or -not (Test-Path variable:IsWindows)) {
            $p = $p -replace '/', '\'
            if (-not $p.StartsWith('\\?\')) { $p = "\\?\$p" }
        }
        return [System.IO.File]::GetLastWriteTimeUtc($p)
    } catch {
        return $null
    }
}

$results = [System.Collections.Generic.List[object]]::new()
$overallAlarm = $false

foreach ($name in $Checkouts.Keys) {
    $root = $Checkouts[$name]
    $checkoutResult = [PSCustomObject]@{
        Name            = $name
        Path            = $root
        Alarm           = $false
        Reasons         = @()
        AgeHours        = 0.0
        Intersects      = $false
        Diverged        = $false
        Ahead           = 0
        Behind          = 0
        TrackedModified = @()
        Untracked       = @()
        QueryError      = $null
        ProtectedWip    = @()
        SyncReason      = $null
        MissingPaths    = @()
        OldestPath      = $null
    }
    try {
        if (-not (Test-Path -LiteralPath $root)) {
            $checkoutResult.Alarm = $true
            $checkoutResult.QueryError = "repo path not found: $root"
            $results.Add($checkoutResult); $overallAlarm = $true
            continue
        }

        # A FAILED fetch does not skip the rest of the check (status/ahead/behind are still computed against the last-known origin/main), but it
        # alarms and sets QueryError: those numbers may be stale (t/2965: an existing origin/main used to hide the failure completely).
        $fetch = Invoke-GitBounded -GitArgs @('-C', $root, 'fetch', '--quiet', 'origin', 'main') -TimeoutMs 60000
        if ($fetch.Failure) {
            $checkoutResult.Alarm = $true
            $checkoutResult.QueryError = "git fetch $($fetch.Failure)"
        }

        # -c core.quotePath=false (t/3634 lesson, reused): a filename containing a shell
        # metacharacter or control byte comes back LITERAL, not octal-quoted, so it round-trips
        # correctly through the NUL-split below instead of silently mismatching every path
        # comparison against git's quoted form. -z itself needs the raw-bytes capture
        # (Invoke-GitRawBytes), never Invoke-GitBounded — see that function's comment.
        $statusResult = Invoke-GitRawBytes -GitArgs @('-C', $root, '-c', 'core.quotePath=false', 'status', '--porcelain', '-z', '--untracked-files=all') -TimeoutMs 60000
        if ($statusResult.Failure) {
            $checkoutResult.Alarm = $true
            $checkoutResult.QueryError = (@($checkoutResult.QueryError, "git status $($statusResult.Failure)") | Where-Object { $_ }) -join '; '
            $results.Add($checkoutResult); $overallAlarm = $true
            continue
        }
        # $statusResult.Bytes is a REAL (possibly zero-length) byte[] here, never collapsed to
        # $null — ConvertFrom-PorcelainZ already treats a zero-length/$null array as "no
        # entries" correctly; the ambiguity this guards against is one level up, at the
        # function-return boundary, not here.
        $entries = ConvertFrom-PorcelainZ -RawBytes $statusResult.Bytes
        $tracked = @($entries | Where-Object { $_.Status -ne '??' } | ForEach-Object { $_.Path })
        # t/3531: Python's cache files are not work anyone has to save; one untracked .pyc kept the age alarm on for good.
        $untracked = @($entries | Where-Object { $_.Status -eq '??' } | ForEach-Object { $_.Path } | Where-Object { $_ -notmatch '(^|/)__pycache__/|\.py[co]$' })
        $checkoutResult.TrackedModified = $tracked
        $checkoutResult.Untracked = $untracked

        # Oldest mtime among every uncommitted path (long-path-safe read). A single unreadable
        # file (deleted mid-scan, permission issue, the >260-char name if the prefix somehow
        # still fails) is EXCLUDED from the oldest-of comparison rather than aborting the whole
        # check — but if EVERY uncommitted path is unreadable, that is indistinguishable from
        # "no mtime data at all," which Get-DataCheckoutDriftVerdict already treats as fail-safe
        # old (see $oldestMtime staying $null below).
        $oldestMtime = $null
        $oldestPath = $null
        $missing = [System.Collections.Generic.List[string]]::new()
        foreach ($relPath in @($tracked + $untracked)) {
            $full = Join-Path $root $relPath
            if (-not (Test-Path -LiteralPath $full)) { $missing.Add($relPath); continue }
            $mt = Get-FileMtimeLongPath -FullPath $full
            if ($null -ne $mt -and ($null -eq $oldestMtime -or $mt -lt $oldestMtime)) { $oldestMtime = $mt; $oldestPath = $relPath }
        }
        $checkoutResult.MissingPaths = @($missing)
        $checkoutResult.OldestPath = $oldestPath

        $aheadRaw = Invoke-GitBounded -GitArgs @('-C', $root, 'rev-list', '--count', 'origin/main..HEAD')
        $behindRaw = Invoke-GitBounded -GitArgs @('-C', $root, 'rev-list', '--count', 'HEAD..origin/main')
        $aheadKnown = (-not $aheadRaw.Failure -and "$($aheadRaw.Lines)" -match '^\d+$')
        $behindKnown = (-not $behindRaw.Failure -and "$($behindRaw.Lines)" -match '^\d+$')
        if (-not $aheadKnown -or -not $behindKnown) {
            # origin/main unresolvable — fail closed rather than silently treating as 0/0 (current).
            $checkoutResult.Alarm = $true
            $why = "could not resolve ahead/behind against origin/main — ahead: $($aheadRaw.Failure ?? "$($aheadRaw.Lines)"); behind: $($behindRaw.Failure ?? "$($behindRaw.Lines)")"
            $checkoutResult.QueryError = (@($checkoutResult.QueryError, $why) | Where-Object { $_ }) -join '; '
            $results.Add($checkoutResult); $overallAlarm = $true
            continue
        }
        $ahead = [int]"$($aheadRaw.Lines)"
        $behind = [int]"$($behindRaw.Lines)"
        $checkoutResult.Ahead = $ahead
        $checkoutResult.Behind = $behind

        $incomingPaths = @()
        if ($behind -gt 0) {
            $incoming = Invoke-GitBounded -GitArgs @('-C', $root, '-c', 'core.quotePath=false', 'diff', '--name-only', 'HEAD', 'origin/main')
            if ($incoming.Failure) {
                # Without the incoming set no collision can be seen: say so, never "no intersection".
                $checkoutResult.Alarm = $true
                $checkoutResult.QueryError = (@($checkoutResult.QueryError, "git diff $($incoming.Failure)") | Where-Object { $_ }) -join '; '
            }
            $incomingPaths = @($incoming.Lines | ForEach-Object { ($_ -replace '\\', '/').Trim() })
        }

        if (Get-Command Get-DataCheckoutDriftVerdict -ErrorAction SilentlyContinue) {
            $v = Get-DataCheckoutDriftVerdict -Name $name -TrackedModified $tracked -Untracked $untracked `
                -OldestUncommittedMtime $oldestMtime -OldestUncommittedPath $oldestPath -Ahead $ahead -Behind $behind -IncomingPaths $incomingPaths `
                -Now $Now -AgeThresholdHours $AgeThresholdHours -ProtectedPaths $ProtectedPaths
            $checkoutResult.Alarm = $checkoutResult.Alarm -or $v.Alarm
            $checkoutResult.Reasons = $v.Reasons
            $checkoutResult.AgeHours = $v.AgeHours
            $checkoutResult.Intersects = $v.Intersects
            $checkoutResult.Diverged = $v.Diverged
            $checkoutResult.ProtectedWip = $v.ProtectedWip
            $checkoutResult.SyncReason = $v.SyncReason
        } else {
            # Fail-safe if the verdict file is missing: alarm whenever there's any uncommitted
            # work or any ahead/behind at all (conservative fallback, never silently clean).
            # t/4056: protected-WIP still checked even on this fallback path -- a missing
            # verdict file must never silently drop the one check that exists to prevent data
            # loss, so this path alone replicates it rather than skipping it.
            $protectedHits = [System.Collections.Generic.List[object]]::new()
            foreach ($p in @($tracked + $untracked)) {
                if ($ProtectedPaths.ContainsKey($p)) {
                    $protectedHits.Add([PSCustomObject]@{ Path = $p; Owner = $ProtectedPaths[$p] })
                }
            }
            if ($protectedHits.Count -gt 0) {
                $owners = @($protectedHits | ForEach-Object { $_.Owner } | Select-Object -Unique)
                $checkoutResult.ProtectedWip = @($protectedHits)
                $checkoutResult.SyncReason = "protected WIP (pov-tag review in progress) — route to $([string]::Join(', ', $owners)), do not sync/restore"
            }
            $hasWork = (($tracked.Count + $untracked.Count) -gt 0)
            $checkoutResult.Alarm = $checkoutResult.Alarm -or $hasWork -or $ahead -gt 0 -or $behind -gt 0
            $checkoutResult.Reasons = @('DataCheckoutDriftVerdict.ps1 missing — conservative fallback')
        }
        if ($missing.Count -gt 0) {
            # Their age cannot be known, so they alarm whatever the age of the files that do exist.
            $checkoutResult.Alarm = $true
            $checkoutResult.Reasons = @($checkoutResult.Reasons) + "$($missing.Count) uncommitted path(s) deleted or missing: $((@($missing) | Select-Object -First 20) -join ', ') (age unknown)"
        }
    } catch {
        $checkoutResult.Alarm = $true
        $checkoutResult.QueryError = "unhandled error checking ${name}: $($_.Exception.Message)"
    }
    $results.Add($checkoutResult)
    if ($checkoutResult.Alarm) { $overallAlarm = $true }
}

[PSCustomObject]@{
    Alarm     = $overallAlarm
    Checkouts = @($results)
}
exit 0
