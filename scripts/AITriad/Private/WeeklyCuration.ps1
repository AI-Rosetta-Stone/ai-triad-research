# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Helpers for Invoke-AITWeeklyCuration (t/3905).

function New-WeeklyError {
    param([string]$Problem, [string[]]$NextSteps)
    New-ActionableError -AsErrorRecord -Goal 'Run the weekly document workflow' -Problem $Problem `
        -Location 'Invoke-AITWeeklyCuration' -NextSteps $NextSteps
}

function Hide-WeeklyEmail {
    # The run record never holds an e-mail address (t/3905#5 point 8).
    param([AllowNull()][string]$Text)
    if (-not $Text) { return '' }
    $Text -replace '[A-Za-z0-9._+-]+(?:@|%40)[A-Za-z0-9-]+\.[A-Za-z0-9.-]+', '[e-mail removed]'
}

function Get-WeeklyId {
    # ISO week of the US Eastern date, e.g. 2027-W01. The week runs Monday to Sunday (t/3902#6).
    param([datetimeoffset]$Now = [datetimeoffset]::UtcNow)
    $Zone = [TimeZoneInfo]::FindSystemTimeZoneById('America/New_York')
    $Local = [TimeZoneInfo]::ConvertTime($Now, $Zone).Date
    '{0}-W{1:D2}' -f [System.Globalization.ISOWeek]::GetYear($Local), [System.Globalization.ISOWeek]::GetWeekOfYear($Local)
}

function Resolve-WeeklyPath {
    # The full path with every link on the way followed, so an alias of a protected folder is still recognised.
    param([string]$Path)
    $Full = [System.IO.Path]::GetFullPath($Path)
    $Current = [System.IO.Path]::GetPathRoot($Full)
    foreach ($Part in $Full.Substring($Current.Length).Split([char[]]'\/', [System.StringSplitOptions]::RemoveEmptyEntries)) {
        $Current = Join-Path $Current $Part
        if (Test-Path -LiteralPath $Current) {
            $Target = (Get-Item -LiteralPath $Current -Force).ResolveLinkTarget($true)
            if ($Target) { $Current = $Target.FullName }
        }
    }
    $Current.TrimEnd('\', '/')
}

function Get-WeeklyProtectedRoots {
    # The configured data and sources folders, ignoring the environment overrides: those are the PI's.
    $Saved = $env:AI_TRIAD_SOURCES_ROOT
    try {
        $env:AI_TRIAD_SOURCES_ROOT = $null
        @((Get-DataRoot -IgnoreEnvOverride), (Get-SourcesDir))
    }
    finally { $env:AI_TRIAD_SOURCES_ROOT = $Saved }
}

function Invoke-WeeklyGit {
    param([string]$Path, [string[]]$Arguments)
    $Output = & git -C $Path @Arguments 2>$null
    [pscustomobject]@{ Code = $LASTEXITCODE; Output = @($Output) }
}

function Invoke-WeeklyGh {
    param([string]$Path, [string[]]$Arguments)
    Push-Location -LiteralPath $Path
    try { $Output = & gh @Arguments 2>$null; [pscustomobject]@{ Code = $LASTEXITCODE; Output = @($Output) } }
    finally { Pop-Location }
}

function Assert-WeeklyWorkCopy {
    # A git copy of its own: not the PI's folder, holding main's latest commit, with no earlier curation PR open. Writes nothing.
    param([string]$Path, [string]$Name, [switch]$ReadOnly)
    if (-not (Test-Path -LiteralPath $Path -PathType Container)) {
        throw (New-WeeklyError "The $Name copy '$Path' does not exist." 'Create a git worktree for the run and pass it.')
    }
    $Real = Resolve-WeeklyPath $Path
    foreach ($Root in Get-WeeklyProtectedRoots) {
        $Kept = Resolve-WeeklyPath $Root
        $Inside = { param($a, $b) $a -eq $b -or $a.StartsWith($b + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase) }
        if ((& $Inside $Real $Kept) -or (& $Inside $Kept $Real)) {
            throw (New-WeeklyError "The $Name copy '$Path' is, or overlaps, the configured folder '$Root'." 'Pass a separate git worktree.')
        }
    }
    # Making the report again only reads the copy, so it may be behind main by then.
    if ($ReadOnly) { return }
    $Remote = Invoke-WeeklyGit $Path @('ls-remote', 'origin', 'refs/heads/main')
    if ($Remote.Code -ne 0 -or $Remote.Output.Count -eq 0) {
        throw (New-WeeklyError "Can't read origin's main for the $Name copy '$Path'." 'Check that it is a git copy and that origin is reachable.')
    }
    $Main = ([string]$Remote.Output[0]).Split("`t")[0]
    if ((Invoke-WeeklyGit $Path @('merge-base', '--is-ancestor', $Main, 'HEAD')).Code -ne 0) {
        throw (New-WeeklyError "The $Name copy is behind main ($Main)." 'Update the copy to origin/main and run again.')
    }
    $Prs = Invoke-WeeklyGh $Path @('pr', 'list', '--state', 'open', '--limit', '100', '--json', 'headRefName')
    if ($Prs.Code -ne 0) {
        throw (New-WeeklyError "Can't list open pull requests for the $Name copy." 'Check that gh is signed in.')
    }
    $Open = @(($Prs.Output -join "`n" | ConvertFrom-Json) | Where-Object { $_.headRefName -like 'curation/weekly-*' })
    if ($Open.Count -gt 0) {
        throw (New-WeeklyError "An earlier curation pull request is still open ($($Open[0].headRefName)) in the $Name repository." 'Merge or close it first.')
    }
}

function Invoke-WeeklyStep {
    # Runs weekly-step.ps1 in a new session and returns its result object.
    param([hashtable]$Arguments)
    $Line = [System.Collections.Generic.List[string]]::new()
    $Argv = @('-NoProfile', '-NonInteractive', '-File', (Join-Path $script:ModuleRoot 'weekly-step.ps1'))
    foreach ($Key in $Arguments.Keys) { $Argv += "-$Key"; $Argv += [string]$Arguments[$Key] }
    & (Join-Path $PSHOME 'pwsh') @Argv | ForEach-Object { $Line.Add([string]$_); Write-Verbose ([string]$_) }
    $Last = @($Line | Where-Object { $_.StartsWith('{"ok":') }) | Select-Object -Last 1
    if (-not $Last) {
        Write-Warning "Invoke-AITWeeklyCuration: the $($Arguments.Step) step ended without a result (exit code $LASTEXITCODE)."
        return [pscustomobject]@{ ok = $false; docId = ''; refused = $false; error = "no result, exit code $LASTEXITCODE" }
    }
    $Last | ConvertFrom-Json
}

function Read-WeeklySpent {
    param([string]$SpendFile)
    [double](Get-Content -Raw -LiteralPath $SpendFile | ConvertFrom-Json).spentUsd
}

function Set-WeeklySpendFile {
    # Sets the limit and keeps what this week already spent, so a rerun never gets the money twice.
    param([string]$SpendFile, [double]$LimitUsd)
    $Spent = if (Test-Path -LiteralPath $SpendFile) { Read-WeeklySpent $SpendFile } else { 0.0 }
    Write-Utf8NoBom -Path $SpendFile -Value (@{ limitUsd = $LimitUsd; spentUsd = $Spent } | ConvertTo-Json)
}

function Get-WeeklyDocumentFolders {
    param([string]$SourcesRoot)
    @(Get-ChildItem -LiteralPath $SourcesRoot -Directory | Where-Object Name -notmatch '^[._]' | ForEach-Object Name)
}

function Resolve-WeeklyImport {
    # Names what a killed or failed import left behind, so it is never read as already done (t/3905#13). The marker holds
    # the folders there were before the import; the run has its own copy, so a new one is that import's. No repair.
    param([string]$MarkerPath, [string]$SourcesRoot, [System.Collections.Generic.List[object]]$Documents)
    if (-not (Test-Path -LiteralPath $MarkerPath)) { return }
    $Marker = Get-Content -Raw -LiteralPath $MarkerPath | ConvertFrom-Json
    $Entry = @($Documents | Where-Object url -ceq $Marker.url) | Select-Object -First 1
    $Left = @(Get-WeeklyDocumentFolders $SourcesRoot | Where-Object { $_ -notin @($Marker.before) })
    if (-not $Entry -or $Entry.docId -or $Left.Count -eq 0) { return }
    $Folder = Join-Path $SourcesRoot $Left[0]
    $Entry.docId = $Left[0]
    $Entry.state = 'incomplete'
    $Entry.missing = @(
        if (-not (Test-Path -LiteralPath (Join-Path $Folder 'snapshot.md'))) { 'snapshot' }
        if (-not (Test-Path -LiteralPath (Join-Path $Folder 'metadata.json'))) { 'metadata' }
        'summary')
    $Entry.reason = "the import did not finish$(if ($Entry.reason) { " ($($Entry.reason))" })"
    Write-Warning "Invoke-AITWeeklyCuration: '$($Entry.docId)' was left incomplete by its import; missing $($Entry.missing -join ', ')."
}

function Resolve-WeeklyGapFile {
    # [{ id, url }]: every entry needs an idea id.
    param([string]$Path)
    try {
        $Full = (Resolve-Path -LiteralPath $Path).Path
        $Items = @(Get-Content -Raw -LiteralPath $Full | ConvertFrom-Json)
    }
    catch { throw (New-WeeklyError "The gap list '$Path' can't be read: $($_.Exception.Message)" 'Pass a JSON file of [{ "id", "url" }].') }
    if (@($Items | Where-Object { -not $_ -or -not $_.PSObject.Properties['id'] -or -not $_.id }).Count -gt 0) {
        throw (New-WeeklyError "An entry of the gap list '$Path' has no id." 'Give every entry the id of the idea searched for.')
    }
    $Full
}

function Get-WeeklyChoice {
    # The chosen list (t/3906): [{ url, pov, reason, settled }], at most 12, matched against the source check.
    param([string]$Path, [object[]]$Checked, [string[]]$Camps)
    try { $Items = @(Get-Content -Raw -LiteralPath $Path | ConvertFrom-Json) }
    catch { throw (New-WeeklyError "The chosen list '$Path' can't be read: $($_.Exception.Message)" 'Fix the JSON.') }
    if ($Items.Count -gt 12) { throw (New-WeeklyError "The chosen list has $($Items.Count) documents; the limit is 12." 'Shorten it.') }
    $Seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
    foreach ($Item in $Items) {
        $Url = if ($Item.PSObject.Properties['url']) { [string]$Item.url } else { '' }
        $Pov = if ($Item.PSObject.Properties['pov']) { [string]$Item.pov } else { '' }
        if (-not $Url -or $Pov -notin $Camps) {
            throw (New-WeeklyError "An entry of the chosen list needs a url and a pov out of: $($Camps -join ', ')." 'Fix the entry.')
        }
        if (-not $Seen.Add($Url)) { continue }
        # Only the address the source check opened can be taken: a row's pdfUrl is never checked (t/3905#16).
        $Row = @($Checked | Where-Object { $_.url -ceq $Url }) | Select-Object -First 1
        $Settled = $Item.PSObject.Properties['settled'] -and $Item.settled -eq $true
        $Refused = if (-not $Row) { 'not in this week''s checked source list' }
        elseif ($Row.status -eq 'refused') { "refused by the source check: $($Row.reason)" }
        elseif ($Row.status -ne 'accepted' -and -not $Settled) { "the source check says $($Row.status), and the entry is not marked settled" }
        else { '' }
        [pscustomobject]@{ Url = $Url; Pov = $Pov; Refused = $Refused }
    }
}
