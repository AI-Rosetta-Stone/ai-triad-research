# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Deploy-TaxEditorRelease: pure classifiers. Every rule the agent used to apply by judgment, as code
# (prompt §6). No I/O here: each function takes recorded data and returns a verdict, so each catalog row
# has a two-armed unit test against a fixture. Dot-sourced by AITriad.psm1.

function ConvertFrom-ReleaseGhApiOutput {
    <#
    .SYNOPSIS
        Parses `gh api -i` output: the status line, the headers (lower-cased) and the JSON body.
    #>
    [CmdletBinding()]
    param([AllowEmptyString()][string]$Raw)
    $status = 0; $headers = @{}; $bodyText = ''
    if ($Raw) {
        $text = $Raw -replace "`r`n", "`n"
        # gh -i prints one header block per response; with redirects there may be several. Use the last.
        $blocks = [regex]::Matches($text, '(?m)^HTTP/[0-9.]+ (\d{3})[^\n]*\n((?:[^\n]+\n)*?)\n')
        if ($blocks.Count -gt 0) {
            $last = $blocks[$blocks.Count - 1]
            $status = [int]$last.Groups[1].Value
            foreach ($h in ($last.Groups[2].Value -split "`n")) {
                if ($h -match '^([^:]+):\s*(.*)$') { $headers[$Matches[1].ToLowerInvariant()] = $Matches[2].Trim() }
            }
            $bodyText = $text.Substring($last.Index + $last.Length)
        }
        else { $bodyText = $text }
    }
    $body = $null
    $trim = $bodyText.Trim()
    if ($trim.StartsWith('{') -or $trim.StartsWith('[')) {
        try { $body = $trim | ConvertFrom-Json -Depth 64 -ErrorAction Stop } catch { $body = $null }
    }
    [pscustomobject]@{ Status = $status; Headers = $headers; Body = $body; BodyText = $bodyText }
}

function Get-ReleaseRateLimitFromBody {
    <#
    .SYNOPSIS
        Reads the core and GraphQL pools from a `rate_limit` response (G2, G3). The core pool is `.rate`
        (also `.resources.core`); GraphQL is `.resources.graphql`. There is no `.rate_limit` (e1ae0207).
    #>
    [CmdletBinding()]
    param($Body)
    function ConvertTo-Pool($p) {
        if (-not $p) { return $null }
        $reset = [DateTimeOffset]::FromUnixTimeSeconds([int64]$p.reset).UtcDateTime
        [pscustomobject]@{ Limit = [int]$p.limit; Remaining = [int]$p.remaining; Used = [int]$p.used; Reset = $reset }
    }
    if (-not $Body) { return $null }
    $core = $null; $gql = $null
    if ($Body.PSObject.Properties['rate']) { $core = ConvertTo-Pool $Body.rate }
    if ($Body.PSObject.Properties['resources']) {
        if (-not $core -and $Body.resources.PSObject.Properties['core']) { $core = ConvertTo-Pool $Body.resources.core }
        if ($Body.resources.PSObject.Properties['graphql']) { $gql = ConvertTo-Pool $Body.resources.graphql }
    }
    if (-not $core) { return $null }
    [pscustomobject]@{ Core = $core; GraphQL = $gql }
}

function Get-ReleaseApiFailureClass {
    <#
    .SYNOPSIS
        Classifies a failed GitHub API call (G1, G4). A 403/429 is RateLimited only when the quota is
        really gone (x-ratelimit-remaining 0, or a rate-limit message confirmed by the rate_limit probe).
        A 403 with quota left is a permission problem (Precondition, t/125). A secondary limit, a 429 with
        quota left, a 5xx or a connection error is Transient.
    .PARAMETER Probe
        The parsed rate_limit result (Get-ReleaseRateLimitFromBody), when the caller fetched one.
    #>
    [CmdletBinding()]
    param(
        [int]$Status,
        [hashtable]$Headers = @{},
        [string]$Message = '',
        [string]$StdErr = '',
        $Probe,
        [switch]$TimedOut
    )
    $text = "$Message $StdErr"
    $resource = if ($Headers.ContainsKey('x-ratelimit-resource')) { $Headers['x-ratelimit-resource'] } else { 'core' }
    $retryAfter = $null
    if ($Headers.ContainsKey('retry-after')) {
        $ra = 0
        if ([int]::TryParse($Headers['retry-after'], [ref]$ra)) { $retryAfter = (Get-ReleaseUtcNow).AddSeconds($ra) }
    }
    $verdict = { param($Class, $Reason, $Reset, $NeedsProbe)
        [pscustomobject]@{ Class = $Class; Reason = $Reason; Reset = $Reset; Resource = $resource; NeedsProbe = [bool]$NeedsProbe } }

    if ($TimedOut) { return (& $verdict 'Transient' 'the call timed out (the process tree was killed)' $null $false) }
    if ($Status -eq 0) {
        if ($text -match '(?i)connection reset|connection refused|i/o timeout|timeout|tls|eof|no such host|dial tcp|network is unreachable|temporary failure|could not resolve') {
            return (& $verdict 'Transient' "network error: $($text.Trim())" $null $false)
        }
        if ($text -match '(?i)not logged in|gh auth login|authentication required') {
            return (& $verdict 'Precondition' 'gh is not authenticated' $null $false)
        }
        return (& $verdict 'Unknown' "no HTTP status: $($text.Trim())" $null $false)
    }
    if ($Status -ge 500) { return (& $verdict 'Transient' "HTTP $Status from GitHub" $null $false) }
    if ($Status -eq 401) { return (& $verdict 'Precondition' 'HTTP 401: the gh token is invalid or expired (gh auth login)' $null $false) }
    if ($Status -eq 403 -or $Status -eq 429) {
        $hdrRemaining = $null
        if ($Headers.ContainsKey('x-ratelimit-remaining')) { $hdrRemaining = [int]$Headers['x-ratelimit-remaining'] }
        $hdrReset = $null
        if ($Headers.ContainsKey('x-ratelimit-reset')) { $hdrReset = [DateTimeOffset]::FromUnixTimeSeconds([int64]$Headers['x-ratelimit-reset']).UtcDateTime }
        $secondary = $text -match '(?i)secondary rate limit|abuse detection'
        $namesLimit = $text -match '(?i)rate limit'
        if ($secondary) {
            return (& $verdict 'Transient' "secondary rate limit (HTTP $Status); quota is not exhausted" $retryAfter $false)
        }
        if ($null -ne $hdrRemaining -and $hdrRemaining -eq 0) {
            if ($Probe) {
                $pool = if ($resource -eq 'graphql' -and $Probe.GraphQL) { $Probe.GraphQL } else { $Probe.Core }
                if ($pool.Remaining -gt 0) { return (& $verdict 'Transient' "HTTP $Status with remaining 0, but the $resource pool has $($pool.Remaining) left now (it just reset)" $null $false) }
                return (& $verdict 'RateLimited' "$resource pool exhausted (remaining 0), resets $($pool.Reset.ToString('HH:mm'))Z" $pool.Reset $false)
            }
            return (& $verdict 'RateLimited' "$resource pool exhausted (x-ratelimit-remaining 0)" $hdrReset $true)
        }
        if ($namesLimit) {
            if (-not $Probe) { return (& $verdict 'Unknown' "HTTP $Status naming a rate limit; confirm with the rate_limit probe" $null $true) }
            $pool = if ($resource -eq 'graphql' -and $Probe.GraphQL) { $Probe.GraphQL } else { $Probe.Core }
            if ($pool.Remaining -eq 0) { return (& $verdict 'RateLimited' "$resource pool exhausted, resets $($pool.Reset.ToString('HH:mm'))Z" $pool.Reset $false) }
            return (& $verdict 'Transient' "HTTP $Status naming a rate limit with $($pool.Remaining) $resource calls left: a secondary limit" $retryAfter $false)
        }
        if ($Status -eq 429) { return (& $verdict 'Transient' 'HTTP 429 with quota left' $retryAfter $false) }
        return (& $verdict 'Precondition' "HTTP 403 with quota left: a permission problem, not a rate limit (t/125): $($Message.Trim())" $null $false)
    }
    if ($Status -eq 404) { return (& $verdict 'NotFound' 'HTTP 404' $null $false) }
    if ($Status -eq 422) { return (& $verdict 'Precondition' "HTTP 422: $($Message.Trim())" $null $false) }
    return (& $verdict 'Unknown' "HTTP $Status`: $($Message.Trim())" $null $false)
}

function Test-ReleaseTrustedEvent {
    # t/591 + verify-deploy-ci.sh trusted(): push to main or epic/**, merge_group, workflow_dispatch.
    [CmdletBinding()]
    param([Alias('Event')][string]$EventName, [string]$HeadBranch)
    return (Test-TrustedCiEvent -EventName $EventName -HeadBranch $HeadBranch) # t/1049: the one rule, Private/TrustedCiRule.ps1
}

function Test-ReleaseTestContainerCountsGreen {
    # verify-deploy-ci.sh counts_green(): success from any trusted event; skipped only from a push to main (t/599).
    [CmdletBinding()]
    param([string]$Result, [Alias('Event')][string]$EventName, [string]$HeadBranch)
    if ($Result -eq 'success') { return $true }
    return ($Result -eq 'skipped' -and $EventName -eq 'push' -and $HeadBranch -eq 'main')
}

function ConvertTo-ReleaseGlobRegex {
    # verify-deploy-ci.sh glob_re(): `**` matches across '/', `*` within one segment.
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Glob)
    $sb = [System.Text.StringBuilder]::new('^')
    for ($i = 0; $i -lt $Glob.Length; $i++) {
        $c = $Glob[$i]
        if ($c -eq '*' -and $i + 1 -lt $Glob.Length -and $Glob[$i + 1] -eq '*') { $null = $sb.Append('.*'); $i++ }
        elseif ($c -eq '*') { $null = $sb.Append('[^/]*') }
        else { $null = $sb.Append([regex]::Escape([string]$c)) }
    }
    $null = $sb.Append('$')
    return $sb.ToString()
}

function Get-ReleaseCiPathsIgnore {
    <#
    .SYNOPSIS
        Reads CI_PATHS_IGNORE out of operations/devops/verify-deploy-ci.sh, so the docs-only rule has one
        source (that script is itself pinned to ci.yml by test-verify-deploy-ci.sh).
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$ScriptPath)
    $text = Get-Content -Raw -LiteralPath $ScriptPath
    $m = [regex]::Match($text, '(?m)^CI_PATHS_IGNORE=\(([^)]*)\)')
    if (-not $m.Success) {
        throw (New-ReleaseStop -Class Precondition -Goal 'Read ci.yml paths-ignore from verify-deploy-ci.sh' `
                -Problem "No CI_PATHS_IGNORE=(...) line in $ScriptPath." -Location 'Get-ReleaseCiPathsIgnore' `
                -NextSteps @('verify-deploy-ci.sh changed shape; update Get-ReleaseCiPathsIgnore to match'))
    }
    return @([regex]::Matches($m.Groups[1].Value, "'([^']+)'") | ForEach-Object { $_.Groups[1].Value })
}

function Test-ReleaseDocsOnlyChange {
    # True when every file (and every rename's previous name) is ignored by ci.yml (verify-deploy-ci.sh).
    [CmdletBinding()]
    param([string[]]$Files = @(), [string[]]$PathsIgnore = @())
    $regexes = @($PathsIgnore | ForEach-Object { ConvertTo-ReleaseGlobRegex -Glob $_ })
    $code = @(foreach ($f in $Files) {
            if (-not $f) { continue }
            $ignored = $false
            foreach ($r in $regexes) { if ($f -match $r) { $ignored = $true; break } }
            if (-not $ignored) { $f }
        })
    [pscustomobject]@{ DocsOnly = ($code.Count -eq 0); CodeFiles = $code }
}

function Get-ReleaseLogSignal {
    <#
    .SYNOPSIS
        Drops the lines where GitHub echoes an inline step's SCRIPT SOURCE (they carry the ESC[36;1m colour
        code). Without this, a signature such as "NOT a descendant of the commit already running in prod" or
        "gate: proceeding --" matches the echoed source of every run, not what the run printed.
    #>
    [CmdletBinding()]
    param([AllowNull()][AllowEmptyString()][string]$Log)
    if ([string]::IsNullOrEmpty($Log)) { return '' }
    return ((($Log -split "`n") | Where-Object { $_ -notmatch '\x1b\[36;1m|\[36;1m' }) -join "`n")
}

function Get-ReleaseStagingGateVerdict {
    <#
    .SYNOPSIS
        Reads deploy-staging.yml's gate job log (T1, T2). Returns the built SHA the gate names and its
        decision: Proceed, ProceedWithGap, AlreadyDeployed (success), or a Skip reason (Precondition).
    #>
    [CmdletBinding()]
    param([AllowEmptyString()][string]$Log)
    $Log = Get-ReleaseLogSignal -Log $Log
    $built = $null
    $m = [regex]::Match($Log, 'Built commit \(from run name\):\s*([0-9a-fA-F]{7,40})')
    if ($m.Success) { $built = $m.Groups[1].Value.ToLowerInvariant() }
    $decision = 'Unknown'; $reason = ''
    $mp = [regex]::Match($Log, 'gate: proceeding -- (.+)')
    $ms = [regex]::Match($Log, 'Auto-Deploy to Staging \((SKIPPED|PROCEEDING WITH GAP)\):\s*(.+)')
    if ($ms.Success) {
        $reason = $ms.Groups[2].Value.Trim()
        if ($ms.Groups[1].Value -eq 'PROCEEDING WITH GAP') { $decision = 'ProceedWithGap' }
        elseif ($reason -match 'already matches staging') { $decision = 'AlreadyDeployed' }
        elseif ($reason -match 'did not push') { $decision = 'SkipPushFalse' }
        elseif ($reason -match 'does not resolve in this checkout') { $decision = 'SkipUnresolvable' }
        elseif ($reason -match 'does not descend') { $decision = 'SkipDowngrade' }
        elseif ($reason -match 'could not be read') { $decision = 'SkipReadFailed' }
        else { $decision = 'SkipOther' }
    }
    elseif ($mp.Success) { $decision = 'Proceed'; $reason = $mp.Groups[1].Value.Trim() }
    [pscustomobject]@{ BuiltSha = $built; Decision = $decision; Reason = $reason }
}

$script:ReleaseScriptBugPatterns = @(
    'cannot be found on this object',                       # StrictMode property read (#426)
    'The property .+ cannot be found',
    'You cannot call a method on a null-valued expression',
    'is not recognized as (the |a )?(name of a )?cmdlet',       # missing dot-source (t/4951)
    'The variable .+ cannot be retrieved because it has not been set',
    'ParameterBindingException',
    'PropertyNotFoundStrict',
    'Cannot index into a null array',
    'Unexpected token .+ in expression or statement'
)

function Test-ReleaseWorkflowScriptBug {
    # T4: a PowerShell runtime error inside a gate script, as opposed to a gate's own verdict.
    [CmdletBinding()]
    param([AllowEmptyString()][string]$Log)
    $Log = Get-ReleaseLogSignal -Log $Log
    foreach ($p in $script:ReleaseScriptBugPatterns) {
        $m = [regex]::Match($Log, $p)
        if ($m.Success) { return [pscustomobject]@{ IsBug = $true; Signature = $m.Value } }
    }
    return [pscustomobject]@{ IsBug = $false; Signature = $null }
}

function Get-ReleaseFailedStep {
    # The first failed job and its first failed step from a jobs response (C5: names compared by prefix elsewhere).
    [CmdletBinding()]
    param([object[]]$Jobs = @())
    foreach ($j in $Jobs) {
        if ($j.conclusion -in @('failure', 'timed_out', 'startup_failure', 'cancelled')) {
            $steps = @(if ($j.PSObject.Properties['steps'] -and $j.steps) { $j.steps })
            $s = $steps | Where-Object { $_.conclusion -in @('failure', 'timed_out', 'cancelled') } | Select-Object -First 1
            return [pscustomobject]@{ Job = $j.name; JobId = $j.id; JobConclusion = $j.conclusion; Step = if ($s) { $s.name } else { $null }; StepCount = $steps.Count }
        }
    }
    return $null
}

function Test-ReleaseJobName {
    # C5: a matrix job is named "name (value)"; match by prefix.
    [CmdletBinding()]
    param([string]$Actual, [string]$Expected)
    if (-not $Actual) { return $false }
    return ($Actual -eq $Expected -or $Actual.StartsWith("$Expected (") -or $Actual.StartsWith("$Expected / "))
}

# Signatures mined from run history (§1.1; run IDs in the PR description and failure-mining notes).
$script:ReleaseContainerSignatures = @(
    @{ RowId = 'K2'; Class = 'Precondition'; Pattern = "ref: [0-9a-f]{7,39}\b(?![0-9a-f])|origin \+refs/heads/[0-9a-f]{7,39}\*"; Reason = 'checkout treated a short SHA as a branch name (dispatch with the full 40-character SHA)' }
    @{ RowId = 'K7'; Class = 'WorkflowBug'; Pattern = 'Unable to resolve action'; Reason = 'an action pin in container.yml does not resolve' }
    @{ RowId = 'K8'; Class = 'WorkflowBug'; Pattern = '--skip-db-update cannot be specified on the first run'; Reason = 'the Trivy scan step is misconfigured (not a CVE finding)' }
    @{ RowId = 'K9'; Class = 'WorkflowBug'; Pattern = 'buildx failed with: failed to build|failed to solve'; Reason = 'the image build itself failed (Dockerfile or build script)' }
)

$script:ReleaseStagingSignatures = @(
    @{ RowId = 'S4'; Class = 'WorkflowBug'; Pattern = 'MOUNT READINESS GATE DEFECT'; Reason = 'the mount-readiness gate crashed (a gate defect, not a mount problem)' }
    @{ RowId = 'S3'; Class = 'GateRefused'; Pattern = 'Mount readiness probe failed after'; Reason = 'the new revision never saw real data on its Azure Files mount' }
    @{ RowId = 'S7'; Class = 'Conflict'; Pattern = 'existing-revision-different-image'; Reason = 'a revision with this suffix already exists with a different image' }
    @{ RowId = 'S2'; Class = 'GateRefused'; Pattern = 'Silent drop: totalEvents did not increase'; Reason = 'the analytics write/read-back probe saw a silent drop (blob backend)' }
    @{ RowId = 'S9'; Class = 'Unknown'; Pattern = 'traffic did not land where expected'; Reason = 'the traffic shift did not land on the new revision' }
    @{ RowId = 'T5'; Class = 'Stalled'; Pattern = 'Health check timed out on new staging revision'; Reason = 'the new revision never became healthy (cold start or crash)' }
    @{ RowId = 'S1'; Class = 'GateRefused'; Pattern = 'Smoke test failed on new staging revision'; Reason = 'the pre-traffic smoke failed on the new revision' }
)

function Get-ReleaseStagingFailureVerdict {
    # Classifies a failed deploy-staging run. T4 (a script crash) wins over every gate verdict.
    [CmdletBinding()]
    param([object[]]$Jobs = @(), [AllowEmptyString()][string]$Log = '')
    $Log = Get-ReleaseLogSignal -Log $Log
    $f = Get-ReleaseFailedStep -Jobs $Jobs
    $where = if ($f) { "job '$($f.Job)', step '$($f.Step)'" } else { 'an unknown step' }
    $bug = Test-ReleaseWorkflowScriptBug -Log $Log
    if ($bug.IsBug) { return [pscustomobject]@{ Class = 'WorkflowBug'; RowId = 'T4'; Reason = "a PowerShell runtime error ('$($bug.Signature)') at $where, not a gate verdict" } }
    if ($f -and $f.Job -eq 'gate') {
        # The gate decides by output and concludes success on a skip; a FAILED gate job is always a script fault (mined S6).
        return [pscustomobject]@{ Class = 'WorkflowBug'; RowId = 'T4'; Reason = "the staging gate job itself failed at $where (a skip concludes success, so this is a script fault)" }
    }
    foreach ($sig in $script:ReleaseStagingSignatures) {
        if ($Log -match $sig.Pattern) { return [pscustomobject]@{ Class = $sig.Class; RowId = $sig.RowId; Reason = "$($sig.Reason) ($where)" } }
    }
    return [pscustomobject]@{ Class = 'GateRefused'; RowId = ''; Reason = "the staging deploy failed at $where; the workflow keeps the prior revision serving" }
}

function Get-ReleaseContainerFailureVerdict {
    <#
    .SYNOPSIS
        Classifies a failed container.yml run from its jobs and the failed-step log (B1, B4, ci-gate).
    #>
    [CmdletBinding()]
    param([object[]]$Jobs = @(), [AllowEmptyString()][string]$Log = '')
    $Log = Get-ReleaseLogSignal -Log $Log
    $f = Get-ReleaseFailedStep -Jobs $Jobs
    if (-not $f) { return [pscustomobject]@{ Class = 'Unknown'; RowId = ''; Reason = 'the run failed but no job reports a failure'; Rerun = $false; Evidence = @() } }
    $where = "job '$($f.Job)', step '$($f.Step)'"
    if ($f.Step -and $f.Step -match '^Trivy blocking gate') {
        $cves = @([regex]::Matches($Log, 'CVE-\d{4}-\d{4,}') | ForEach-Object { $_.Value } | Select-Object -Unique)
        return [pscustomobject]@{ Class = 'GateRefused'; RowId = 'B1'; Reason = "Trivy blocked the image on fixable HIGH/CRITICAL findings ($where)"; Rerun = $false; Evidence = $cves }
    }
    # Mined (K5): an API 403/500 inside the CI-verify step is printed as "CI run N failed"; match it first.
    if ($Log -match 'cannot verify CI|HTTP 403: API rate limit exceeded|API rate limit exceeded for installation') {
        return [pscustomobject]@{ Class = 'RateLimited'; RowId = 'P2/B4'; Reason = "the build's CI check could not read GitHub (rate limit) ($where); not a CI failure"; Rerun = $true; Evidence = @() }
    }
    if ((Test-ReleaseJobName -Actual $f.Job -Expected 'ci-gate') -and $Log -match 'failed to get run: HTTP 5\d\d|"message":\s*"Server Error"') {
        return [pscustomobject]@{ Class = 'Transient'; RowId = 'G4/K5'; Reason = "the build's CI check hit a GitHub 5xx ($where); not a CI failure"; Rerun = $true; Evidence = @() }
    }
    foreach ($sig in $script:ReleaseContainerSignatures) {
        if ($Log -match $sig.Pattern) {
            return [pscustomobject]@{ Class = $sig.Class; RowId = $sig.RowId; Reason = "$($sig.Reason) ($where)"; Rerun = $false; Evidence = @() }
        }
    }
    if ($f.Step -and ($f.Step -match '^Wait for API quota|^Extract version from tag') -and $Log -match '(?i)rate limit|quota') {
        return [pscustomobject]@{ Class = 'RateLimited'; RowId = 'B4'; Reason = "the metadata action ran out of GitHub quota inside the workflow ($where)"; Rerun = $true; Evidence = @() }
    }
    if (Test-ReleaseJobName -Actual $f.Job -Expected 'ci-gate') {
        return [pscustomobject]@{ Class = 'Precondition'; RowId = 'C7'; Reason = "the build's ci-gate found no green trusted CI ($where)"; Rerun = $false; Evidence = @() }
    }
    if ($f.Step -and $f.Step -match '^Warm Trivy vuln DB|^Pre-pull buildkit image|^Install Trivy') {
        return [pscustomobject]@{ Class = 'Transient'; RowId = 'B-infra'; Reason = "an infrastructure download failed ($where); the workflow says this is not a CVE finding"; Rerun = $true; Evidence = @() }
    }
    if ($f.Step -and $f.Step -match '^Verify per-SHA tag exists') {
        return [pscustomobject]@{ Class = 'WorkflowBug'; RowId = 'B3'; Reason = "the pushed tag was not visible in GHCR ($where)"; Rerun = $false; Evidence = @() }
    }
    return [pscustomobject]@{ Class = 'Unknown'; RowId = ''; Reason = "the build failed at $where with no known signature"; Rerun = $false; Evidence = @() }
}

$script:ReleaseProdSignatures = @(
    @{ RowId = 'D4'; Class = 'Precondition'; Pattern = 'not allowed to deploy to production|environment protection rules|deployment branch policy'; Reason = "the production environment rejected the dispatch ref (it accepts main only)" }
    @{ RowId = 'P2'; Class = 'RateLimited'; Pattern = 'cannot verify CI|HTTP 403: API rate limit exceeded|failed to get run: HTTP 5\d\d'; Reason = "preflight could not verify CI (a GitHub rate limit or API error, not a CI failure)" }
    @{ RowId = 'A11'; Class = 'Precondition'; Pattern = 'sha input is invalid'; Reason = "the sha input was rejected (it must be a hex commit SHA)" }
    @{ RowId = 'A12'; Class = 'Stalled'; Pattern = 'is still in_progress in CI run'; Reason = "preflight timed out waiting for the SHA's CI run" }
    @{ RowId = 'A5'; Class = 'Transient'; Pattern = 'AADSTS700024'; Reason = "the Azure OIDC assertion expired mid-job" }
    @{ RowId = 'A6'; Class = 'Precondition'; Pattern = 'AADSTS700213'; Reason = "no matching federated identity record for the job's OIDC subject" }
    @{ RowId = 'A3'; Class = 'WorkflowBug'; Pattern = '"code":\s*"InvalidTemplate"'; Reason = "ARM rejected main.bicep's compiled template (InvalidTemplate)" }
    @{ RowId = 'A9'; Class = 'GateRefused'; Pattern = 'Config drift detected \('; Reason = "deployed config differs from the Bicep intent" }
    @{ RowId = 'P1'; Class = 'Precondition'; Pattern = 'ImageTagNotFound|No GHCR image is tagged'; Reason = "preflight found no image for the SHA" }
    @{ RowId = 'P3'; Class = 'Precondition'; Pattern = 'No completed green CI run|No CI run found for commit|no CI on [0-9a-f]+: the commits since|finished with test-container'; Reason = "preflight found no trusted green CI run for the SHA" }
    # T4194 (t/2392): the t/4194 guard failed CLOSED on a failed read of the prod revision name. It is listed before P4 so a run that merely mentions IDENTITY_MAP (the t/1252 mask lines) is never read as P4.
    @{ RowId = 'T4194'; Class = 'GateRefused'; Pattern = 't/4194 guard: the older-than-running check was INCONCLUSIVE'; Reason = "the t/4194 older-than-running guard could not read prod's revision name and refused fail-closed (a failed read, not a finding about the commit)" }
    # P4 matches the gate's OWN message (t/2392): the bare token also appears in every run's t/1252 mask lines (MASK_IDENTITY_MAP, 'log masks registered for ADMIN_USERS and IDENTITY_MAP').
    @{ RowId = 'P4'; Class = 'GateRefused'; Pattern = "Deploy production with a complete IDENTITY_MAP|t/4326 IDENTITY_MAP|required entry '[^']+=' is missing|secrets\.IDENTITY_MAP contains a quote"; StepPattern = 'IDENTITY_MAP'; Reason = "IDENTITY_MAP is incomplete; this touches auth" }
    @{ RowId = 'P5'; Class = 'GateRefused'; Pattern = 'NOT a descendant of the commit already running in prod'; Reason = "the downgrade gate refused: the SHA is not a descendant of prod's" }
    @{ RowId = 'P6'; Class = 'GateRefused'; Pattern = 'what-if detected resource DELETIONS'; StepPattern = '^Preview Bicep changes'; Reason = "the Bicep what-if refused (a resource Delete)" }
)

function Get-ReleaseProdRunVerdict {
    <#
    .SYNOPSIS
        Classifies a completed deploy-azure.yml run from its jobs (step conclusions) and failed-step log
        (P1-P8, P10, D4). Rollback and Sev-1 are read from which recovery steps actually ran.
    #>
    [CmdletBinding()]
    param([object[]]$Jobs = @(), [AllowEmptyString()][string]$Log = '', [string]$RunConclusion)
    $Log = Get-ReleaseLogSignal -Log $Log
    $deploy = $Jobs | Where-Object { Test-ReleaseJobName -Actual $_.name -Expected 'deploy' } | Select-Object -First 1
    $ran = @{}
    if ($deploy -and $deploy.PSObject.Properties['steps'] -and $deploy.steps) {
        foreach ($s in @($deploy.steps)) { $ran[$s.name] = $s.conclusion }
    }
    $stepRan = { param($prefix) foreach ($k in $ran.Keys) { if ($k.StartsWith($prefix) -and $ran[$k] -in @('success', 'failure')) { return $true } }; return $false }

    # Mined: the jobs API marks only the rollback step failed; the gate that caused it is found in the full
    # job log. `##[error]WARNING:` lines are Bicep warnings on stderr, never a cause.
    $cleanLog = (($Log -split "`n") | Where-Object { $_ -notmatch '##\[error\]WARNING:' }) -join "`n"
    $cause = $null
    foreach ($sig in @($script:ReleaseProdSignatures) + @($script:ReleaseStagingSignatures)) { if ($cleanLog -match $sig.Pattern) { $cause = $sig; break } }
    if (-not $cause) {
        $m = [regex]::Match($cleanLog, '##\[error\](Deploy gate FAILED: [^\n]+|Smoke test failed[^\n]*|Persona matrix[^\n]*|t/4242 AC2 FAILED[^\n]*)')
        if ($m.Success) { $cause = @{ RowId = 'P7'; Class = 'GateRefused'; Reason = $m.Groups[1].Value.Trim() } }
    }
    $causeText = if ($cause) { " Cause: $($cause.Reason)$(if ($cause.RowId) { " ($($cause.RowId))" })." } else { '' }

    if ((& $stepRan 'Sev-1 alert')) {
        if ($cause -and $cause.RowId -eq 'P5') {
            # Mined A8: a P5 refusal still ran the rollback path and raised a false Sev-1. The caller re-reads
            # prod /health; only if prod is not serving does this become an incident.
            return [pscustomobject]@{ Class = 'GateRefused'; RowId = 'P5/A8'; Reason = "the downgrade gate refused, and the rollback path then raised a Sev-1 that may be false (A8).$causeText"; RolledBack = $false; VerifyServing = $true }
        }
        return [pscustomobject]@{ Class = 'Incident'; RowId = 'P8'; Reason = "SEV-1: the restored revision was not verified serving after a rollback.$causeText"; RolledBack = $true; VerifyServing = $false }
    }
    if ((& $stepRan 'Rollback on failure') -or (& $stepRan 'Rollback for AC2 failure')) {
        return [pscustomobject]@{ Class = 'RolledBack'; RowId = 'P7'; Reason = "a gate failed and the workflow rolled traffic back to the previous revision.$causeText"; RolledBack = $true; VerifyServing = $false; CauseRowId = if ($cause) { $cause.RowId } else { $null } }
    }
    if ($RunConclusion -eq 'success') {
        return [pscustomobject]@{ Class = 'Succeeded'; RowId = ''; Reason = 'the run succeeded'; RolledBack = $false }
    }
    $f = Get-ReleaseFailedStep -Jobs $Jobs
    foreach ($sig in $script:ReleaseProdSignatures) {
        $stepHit = $sig.ContainsKey('StepPattern') -and $f -and $f.Step -and ($f.Step -match $sig.StepPattern)
        if ($stepHit -or ($Log -match $sig.Pattern)) {
            return [pscustomobject]@{ Class = $sig.Class; RowId = $sig.RowId; Reason = $sig.Reason; RolledBack = $false }
        }
    }
    if ($f -and $f.Step -and $f.Step -match '^Deploy Bicep template') {
        # P10 (lesson 2026-06-20): judge from the STEP log, never from `az deployment list`.
        if ($Log -match '"provisioningState"\s*:\s*"Succeeded"' -and $Log -match 'BCP\d{3}') {
            return [pscustomobject]@{ Class = 'WorkflowBug'; RowId = 'P10'; Reason = 'the ARM deployment reports Succeeded but the step failed on Bicep stderr warnings (a false red)'; RolledBack = $false }
        }
        return [pscustomobject]@{ Class = 'Unknown'; RowId = 'P10'; Reason = "the Bicep apply step failed; read its step log before classifying"; RolledBack = $false }
    }
    if ($f -and (Test-ReleaseJobName -Actual $f.Job -Expected 'deploy') -and $f.StepCount -eq 0) {
        return [pscustomobject]@{ Class = 'Precondition'; RowId = 'D4'; Reason = 'the deploy job failed before any step ran (environment protection rejection)'; RolledBack = $false }
    }
    $where = if ($f) { "job '$($f.Job)', step '$($f.Step)'" } else { 'an unknown step' }
    return [pscustomobject]@{ Class = 'Unknown'; RowId = ''; Reason = "the deploy failed at $where with no known signature"; RolledBack = $false }
}

function Test-ReleaseKnownFlaky {
    # C7: only a failure whose job/step/log match an entry in release-known-flaky.json is re-run, once.
    [CmdletBinding()]
    param([object[]]$Entries = @(), [string]$Job, [string]$Step, [AllowEmptyString()][string]$Log = '')
    $Log = Get-ReleaseLogSignal -Log $Log
    foreach ($e in $Entries) {
        if ($e['job'] -and -not (Test-ReleaseJobName -Actual $Job -Expected $e['job'])) { continue }
        if ($e['step'] -and -not ($Step -and $Step.StartsWith($e['step']))) { continue }
        if ($e['pattern'] -and -not ($Log -match $e['pattern'])) { continue }
        return [pscustomobject]@{ Flaky = $true; Id = $e['id']; Evidence = $e['evidence'] }
    }
    return [pscustomobject]@{ Flaky = $false; Id = $null; Evidence = $null }
}

function Get-ReleaseSmokeVerdict {
    <#
    .SYNOPSIS
        Judges Invoke-TaxEditorSmokeTest per category, never by OverallPass (lesson #71, T6).
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Result, [string[]]$AdvisoryCategories = @())
    $cats = @($Result.Categories)
    $failed = @($cats | Where-Object { $_.Fail -gt 0 -and $_.Category -notin $AdvisoryCategories })
    $advisory = @($cats | Where-Object { $_.Fail -gt 0 -and $_.Category -in $AdvisoryCategories })
    $pass = [bool]$Result.HealthOk -and [bool]$Result.AzureOk -and $failed.Count -eq 0 -and $cats.Count -gt 0
    $reasons = @()
    if (-not $Result.HealthOk) { $reasons += 'health probe not healthy' }
    if (-not $Result.AzureOk) { $reasons += 'Azure checks not healthy' }
    if ($cats.Count -eq 0) { $reasons += 'no categories were reported (empty smoke result)' }
    foreach ($c in $failed) { $reasons += "category '$($c.Category)': $($c.Fail) failed" }
    [pscustomobject]@{
        Pass     = $pass
        Summary  = "$($Result.EndpointsPassed)/$($Result.EndpointsTotal)"
        Reasons  = $reasons
        Advisory = @($advisory | ForEach-Object { "category '$($_.Category)': $($_.Fail) failed (advisory)" })
    }
}

function Get-ReleaseFunctionBody {
    <#
    .SYNOPSIS
        The text of one top-level TypeScript function (or const), from its declaration line to the first column-0 closing line (t/1179).
    .DESCRIPTION
        Deliberately line-based, not a brace counter: a '}' inside a string, template or regex cannot end the body early and hide
        a later change. Returns $null when the declaration or a column-0 closing line is not found, so the caller fails closed.
    #>
    [CmdletBinding()]
    param([AllowNull()][string]$Text, [Parameter(Mandatory)][string]$Name)
    if ([string]::IsNullOrEmpty($Text)) { return $null }
    $lines = $Text -split '\r?\n'
    $decl = '^(export\s+)?(default\s+)?(async\s+)?(function\*?|const|let)\s+' + [regex]::Escape($Name) + '\b'
    $starts = @(for ($i = 0; $i -lt $lines.Count; $i++) { if ($lines[$i] -match $decl) { $i } })
    if ($starts.Count -ne 1) { return $null }   # absent, or ambiguous: fail closed
    for ($j = $starts[0] + 1; $j -lt $lines.Count; $j++) {
        if ($lines[$j] -match '^[\}\)]') { return (($lines[$starts[0]..$j]) -join "`n") }
    }
    return $null
}

function Test-ReleaseSerializeGuardedUnchanged {
    <#
    .SYNOPSIS
        Are the serialize-path guarded functions byte-identical at prod's SHA and at the target SHA? (t/1179, serialize-canary.md scope note)
    .DESCRIPTION
        Specs are 'path::functionName'. Fails closed: any spec that cannot be read or extracted at either SHA, any API error and an
        empty spec list return Unchanged = $false with the reason, so the canary stays required. Returns @{ Unchanged; Reason; Hashes }.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$BaseSha, [Parameter(Mandatory)][string]$HeadSha, [string[]]$Specs = @())
    $hashes = [System.Collections.Generic.List[string]]::new()
    if (@($Specs).Count -eq 0) { return @{ Unchanged = $false; Reason = 'no guarded functions are configured'; Hashes = @() } }
    foreach ($spec in $Specs) {
        $parts = $spec -split '::', 2
        if ($parts.Count -ne 2 -or -not $parts[0] -or -not $parts[1]) { return @{ Unchanged = $false; Reason = "malformed guarded-function entry '$spec'"; Hashes = @() } }
        $got = @{}
        foreach ($which in @(@('base', $BaseSha), @('head', $HeadSha))) {
            try { $text = Get-ReleaseFileTextAtSha -Ctx $Ctx -Path $parts[0] -Sha $which[1] }
            catch { return @{ Unchanged = $false; Reason = "could not read $($parts[0]) at $($which[0]) $($which[1]): $($_.Exception.Message)"; Hashes = @() } }
            $body = Get-ReleaseFunctionBody -Text $text -Name $parts[1]
            if ($null -eq $body) { return @{ Unchanged = $false; Reason = "$($parts[1]) was not found (or not extractable) in $($parts[0]) at $($which[0]) $($which[1])"; Hashes = @() } }
            $got[$which[0]] = [System.BitConverter]::ToString([System.Security.Cryptography.SHA256]::HashData([System.Text.Encoding]::UTF8.GetBytes($body))).Replace('-', '').ToLowerInvariant()
        }
        if ($got['base'] -ne $got['head']) { return @{ Unchanged = $false; Reason = "$($parts[1]) in $($parts[0]) changed between prod and the target"; Hashes = @() } }
        $hashes.Add("$($parts[1])=$($got['head'].Substring(0, 12))")
    }
    return @{ Unchanged = $true; Reason = ''; Hashes = $hashes.ToArray() }
}

function Test-ReleaseTouchesPaths {
    # Which changed files match any of the given globs (bicep/env wiring, serialize path).
    [CmdletBinding()]
    param([string[]]$Files = @(), [string[]]$Globs = @())
    $regexes = @($Globs | ForEach-Object { ConvertTo-ReleaseGlobRegex -Glob $_ })
    return @(foreach ($f in $Files) { foreach ($r in $regexes) { if ($f -match $r) { $f; break } } })
}
