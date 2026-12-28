# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
    t/3646 drift-guard: verify the committed required-contexts SSOT matches live branch protection.
.DESCRIPTION
    The SSOT (.github/ci/required-contexts.json) is a MIRROR of the required status checks on main;
    branch protection is authoritative. workflow-lint enforces its required-context rules against the
    workflows named in the SSOT, so a STALE SSOT makes the lint enforce the wrong set. This guard must
    be green on main BEFORE the lint is promoted to blocking (TL t/3646 ruling 1).

    Two ways to read, never switched between automatically (t/3666):
    - Default: the protection endpoints, which need admin read. Compares everything, `strict` included.
    - -PublicRead: the `protection` block of `GET /repos/{repo}/branches/main`, which needs no admin
      right, so the scheduled workflow runs it with the built-in token. `strict` is published only to
      admins and is NOT compared.
    A read that fails, or lacks a field the comparison needs, FAILS DEGRADED (exit 2), never a silent
    green — "could not verify" must not read as "in sync".

    Exit codes: 0 = in sync; 1 = DRIFT (details printed); 2 = could-not-verify (gh/SSOT unavailable).
.PARAMETER Repo
    owner/name. Default AI-Rosetta-Stone/ai-triad-research.
.PARAMETER SsotPath
    Path to the SSOT JSON. Default: <repo-root>/.github/ci/required-contexts.json.
.PARAMETER PublicRead
    Read the public `branches/main` block instead of the admin-only protection endpoints; `strict` is not compared.
#>

[CmdletBinding()]
param(
    [string]$Repo = 'AI-Rosetta-Stone/ai-triad-research',
    [string]$SsotPath,
    [switch]$PublicRead
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Continue'

# t/3666: whatever a check did not foresee ends the run as "could not verify". Without this, a read of a missing
# property only prints an error, the script carries on, and the run can still end IN SYNC.
trap {
    Write-Host "::error::required-contexts drift-guard: unexpected error ($($_.Exception.Message)) — cannot verify (exit 2, NOT in-sync)."
    exit 2
}
function Exit-Unverified([string]$Why) {
    Write-Host "::error::required-contexts drift-guard: $Why — cannot verify (exit 2, NOT in-sync)."
    exit 2
}
function Get-Field($Object, [string]$Name) {
    # The comma keeps an empty list an empty list, so it is not reported as a missing field.
    if ($null -ne $Object -and $Object.PSObject.Properties[$Name] -and $null -ne $Object.$Name) { return , $Object.$Name }
    return $null
}
# What GitHub no longer sends is "could not verify", never "not there" (drift) and never "not checked" (in sync).
function Get-RequiredField($Object, [string]$Name, [string]$Where) {
    $value = Get-Field $Object $Name
    if ($null -eq $value) { Exit-Unverified "$Where has no '$Name' field" }
    return , $value
}

. "$PSScriptRoot/RequiredContextsDriftVerdict.ps1"
. "$PSScriptRoot/RulesetAlertGatingVerdict.ps1"

if (-not $SsotPath) {
    $repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)   # operations/devops -> repo root
    $SsotPath = Join-Path $repoRoot '.github/ci/required-contexts.json'
}

# ── Load the SSOT ────────────────────────────────────────────────────────────
if (-not (Test-Path -LiteralPath $SsotPath)) {
    Write-Host "::error::required-contexts drift-guard: SSOT not found at $SsotPath — cannot verify (exit 2)."
    exit 2
}
try {
    $ssotJson = Get-Content -LiteralPath $SsotPath -Raw | ConvertFrom-Json
    $ssotContexts = @($ssotJson.required_contexts | ForEach-Object { $_.context } | Where-Object { $_ })
    $ssotPinEntries = @($ssotJson.required_contexts | Where-Object { $_.context })   # t/728: each entry's app_id
} catch {
    Write-Host "::error::required-contexts drift-guard: SSOT malformed ($($_.Exception.Message)) — cannot verify (exit 2)."
    exit 2
}
if ($ssotContexts.Count -eq 0) {
    Write-Host "::error::required-contexts drift-guard: SSOT has no required_contexts — cannot verify (exit 2)."
    exit 2
}
# t/3804 PR-1: `strict` must be DECLARED in the SSOT, not assumed or hardcoded in this script body
# — an undeclared expectation is prose again, which is the t/3803 root cause this whole thread
# traces back to. Missing field -> cannot verify (same discipline as empty required_contexts).
if (-not $ssotJson.PSObject.Properties['strict']) {
    Write-Host "::error::required-contexts drift-guard: SSOT has no 'strict' field — cannot verify (exit 2)."
    exit 2
}
$ssotStrict = [bool]$ssotJson.strict

# ── Read live branch protection: -PublicRead, or the admin endpoints ─────────
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
    Write-Host "::error::required-contexts drift-guard: gh not on PATH — cannot read branch protection (exit 2)."
    exit 2
}
if (-not $ssotJson.PSObject.Properties['enforce_admins']) {
    Write-Host "::error::required-contexts drift-guard: SSOT has no 'enforce_admins' field — cannot verify (exit 2)."
    exit 2
}
$ssotEnforceAdmins = [bool]$ssotJson.enforce_admins

if ($PublicRead) {
    # t/3666: the public block. Every field the comparison needs must be there; GitHub decides what it
    # publishes, so a field that disappears is "could not verify", never in sync.
    $branchRaw = & gh api "repos/$Repo/branches/main" 2>&1
    if ($LASTEXITCODE -ne 0) {
        $txt = ($branchRaw | ForEach-Object { "$_" }) -join ' '
        Exit-Unverified "could not read branches/main — gh error: $($txt.Substring(0,[Math]::Min(160,$txt.Length)))"
    }
    try { $branch = ($branchRaw | ForEach-Object { "$_" }) -join "`n" | ConvertFrom-Json }
    catch { Exit-Unverified "branches/main payload unparseable ($($_.Exception.Message))" }
    $protectionBlock = Get-Field $branch 'protection'
    if ($null -eq $protectionBlock) { Exit-Unverified "branches/main has no 'protection' block" }
    $rsc = Get-Field $protectionBlock 'required_status_checks'
    if ($null -eq $rsc) { Exit-Unverified "branches/main has no 'protection.required_status_checks'" }
    # No fallback to the legacy `contexts[]`: it carries no App ids.
    $publicChecks = Get-Field $rsc 'checks'
    if ($null -eq $publicChecks) { Exit-Unverified "branches/main has no 'protection.required_status_checks.checks' list" }
    $apiChecks = @($publicChecks | Where-Object { Get-Field $_ 'context' } | ForEach-Object {
            [PSCustomObject]@{ context = $_.context; app_id = (Get-Field $_ 'app_id') }
        })
    $apiContexts = @($apiChecks | ForEach-Object { $_.context })
    if ($apiContexts.Count -eq 0) { Exit-Unverified "'protection.required_status_checks.checks' is empty" }
    $level = Get-Field $rsc 'enforcement_level'
    if ($level -ceq 'everyone') { $apiEnforceAdmins = $true }
    elseif ($level -cin @('non_admins', 'off')) { $apiEnforceAdmins = $false }
    else { Exit-Unverified "'protection.required_status_checks.enforcement_level' is missing or unknown (got '$level')" }
    $ssotStrict = $null
    $apiStrict = $null
    Write-Host "required-contexts drift-guard: 'strict' is NOT compared (-PublicRead: GitHub shows it only to admins)."
}
else {
    $apiRaw = & gh api "repos/$Repo/branches/main/protection/required_status_checks" 2>&1
    $apiExit = $LASTEXITCODE
    if ($apiExit -ne 0) {
        $txt = ($apiRaw | ForEach-Object { "$_" }) -join ' '
        $why = if ($txt -match '(?i)404|not.*admin|must have admin|resource not accessible|403') {
            'no admin access to branch protection (the Actions default GITHUB_TOKEN lacks it — run with an admin gh/PAT)'
        } elseif ($txt -match '(?i)auth|login|token') { 'gh not authenticated' }
        else { "gh error: $($txt.Substring(0,[Math]::Min(160,$txt.Length)))" }
        Write-Host "::error::required-contexts drift-guard: could not read branch protection — $why (exit 2, NOT in-sync)."
        exit 2
    }
    try {
        $api = ($apiRaw | ForEach-Object { "$_" }) -join "`n" | ConvertFrom-Json
        # Prefer the modern `checks[].context`; fall back to the legacy `contexts[]`.
        $apiContexts = @()
        if ($api.PSObject.Properties['checks'] -and $api.checks) { $apiContexts = @($api.checks | ForEach-Object { $_.context }) }
        elseif ($api.PSObject.Properties['contexts']) { $apiContexts = @($api.contexts) }
        $apiContexts = @($apiContexts | Where-Object { $_ })
        # t/728: the App pin of each live context. The legacy `contexts[]` shape has none, so it reads as unpinned (fail closed).
        $apiChecks = @($apiContexts | ForEach-Object {
                $ctx = $_
                $hit = if ($api.PSObject.Properties['checks'] -and $api.checks) { @($api.checks | Where-Object { $_.context -eq $ctx }) | Select-Object -First 1 } else { $null }
                [PSCustomObject]@{ context = $ctx; app_id = $(if ($hit -and $hit.PSObject.Properties['app_id']) { $hit.app_id } else { $null }) }
            })
    } catch {
        Write-Host "::error::required-contexts drift-guard: branch-protection payload unparseable ($($_.Exception.Message)) — cannot verify (exit 2)."
        exit 2
    }
    if ($apiContexts.Count -eq 0) {
        Write-Host "::error::required-contexts drift-guard: branch protection returned zero required contexts — cannot verify (exit 2)."
        exit 2
    }
    # t/3804 PR-1: `strict` is ALREADY IN THIS PAYLOAD (`{checks, contexts, contexts_url, strict, url}`
    # per the sub-resource this guard already queries at :63) — no second API call, no endpoint change.
    # Missing field here would mean GitHub changed its response shape; fail degraded, never silent-pass.
    if (-not $api.PSObject.Properties['strict']) {
        Write-Host "::error::required-contexts drift-guard: branch-protection payload has no 'strict' field — cannot verify (exit 2)."
        exit 2
    }
    $apiStrict = [bool]$api.strict

    # t/3804 PR-2: `enforce_admins` is NOT in the required_status_checks sub-resource (confirmed:
    # [checks, contexts, contexts_url, strict, url] — no enforce_admins key). It lives on the PARENT
    # /protection endpoint. Per TL/SO's parse-trap warning: do NOT repoint the call above to /protection
    # — its contexts nest at .required_status_checks.checks[].context, not .checks[].context, so the
    # existing parse at :86-88 would silently find zero contexts and fall into the exit-2 "zero
    # contexts" arm (degraded, but with a misleading PAT/permissions-looking signature). Add a SEPARATE
    # second call instead; the working contexts parse above is untouched.

    $protectionRaw = & gh api "repos/$Repo/branches/main/protection" 2>&1
    $protectionExit = $LASTEXITCODE
    if ($protectionExit -ne 0) {
        $txt = ($protectionRaw | ForEach-Object { "$_" }) -join ' '
        $why = if ($txt -match '(?i)404|not.*admin|must have admin|resource not accessible|403') {
            'no admin access to branch protection (the Actions default GITHUB_TOKEN lacks it — run with an admin gh/PAT)'
        } elseif ($txt -match '(?i)auth|login|token') { 'gh not authenticated' }
        else { "gh error: $($txt.Substring(0,[Math]::Min(160,$txt.Length)))" }
        Write-Host "::error::required-contexts drift-guard: could not read branch protection (parent endpoint, for enforce_admins) — $why (exit 2, NOT in-sync)."
        exit 2
    }
    try {
        $protection = ($protectionRaw | ForEach-Object { "$_" }) -join "`n" | ConvertFrom-Json
    } catch {
        Write-Host "::error::required-contexts drift-guard: branch-protection (parent) payload unparseable ($($_.Exception.Message)) — cannot verify (exit 2)."
        exit 2
    }
    if (-not $protection.PSObject.Properties['enforce_admins'] -or -not $protection.enforce_admins.PSObject.Properties['enabled']) {
        Write-Host "::error::required-contexts drift-guard: branch-protection (parent) payload has no 'enforce_admins.enabled' field — cannot verify (exit 2)."
        exit 2
    }
    $apiEnforceAdmins = [bool]$protection.enforce_admins.enabled
}

# ── t/4567 C2: merge-queue ruleset alert-gating (optional — only checked when the SSOT ──
# declares `merge_queue_ruleset`). Alert-gating moved OUT of classic protection and INTO
# this ruleset's own `code_scanning` rule (see required-contexts.json's _comment and
# deploy/azure/runbooks/merge-queue-switch.md's Coupling warning) — disabling or
# misconfiguring the ruleset silently drops it with classic protection looking unchanged.
$rulesetExpected = $ssotJson.PSObject.Properties['merge_queue_ruleset']
$rsExpectedActive = $null
$rsExpectedTool = $null
$rsExpectedSecurityAlertsThreshold = $null
$rsExpectedAlertsThreshold = $null
$rsActualActive = $null
$rsActualTool = $null
$rsActualSecurityAlertsThreshold = $null
$rsActualAlertsThreshold = $null
$rulesetPinChecked = $false
$rulesetPinEntries = @()
if ($rulesetExpected -and $ssotJson.merge_queue_ruleset.PSObject.Properties['name']) {
    $rsName = $ssotJson.merge_queue_ruleset.name
    $rsExpectedActive = [bool]$ssotJson.merge_queue_ruleset.active
    if ($ssotJson.merge_queue_ruleset.PSObject.Properties['code_scanning_rule']) {
        $rsExpectedTool = $ssotJson.merge_queue_ruleset.code_scanning_rule.tool
        $rsExpectedSecurityAlertsThreshold = $ssotJson.merge_queue_ruleset.code_scanning_rule.security_alerts_threshold
        $rsExpectedAlertsThreshold = $ssotJson.merge_queue_ruleset.code_scanning_rule.alerts_threshold
    }

    $rulesetsRaw = & gh api "repos/$Repo/rulesets" 2>&1
    $rulesetsExit = $LASTEXITCODE
    if ($rulesetsExit -ne 0) {
        $txt = ($rulesetsRaw | ForEach-Object { "$_" }) -join ' '
        Write-Host "::error::required-contexts drift-guard: could not list rulesets to find '$rsName' — gh error: $($txt.Substring(0,[Math]::Min(160,$txt.Length))) (exit 2, NOT in-sync)."
        exit 2
    }
    try {
        $rulesets = ($rulesetsRaw | ForEach-Object { "$_" }) -join "`n" | ConvertFrom-Json
    } catch {
        Write-Host "::error::required-contexts drift-guard: rulesets list payload unparseable ($($_.Exception.Message)) — cannot verify (exit 2)."
        exit 2
    }
    # A list entry without a name could be the declared ruleset, so absence cannot be concluded from such a list.
    $entries = @($rulesets | Where-Object { $null -ne $_ })
    foreach ($entry in $entries) { $null = Get-RequiredField $entry 'name' 'a ruleset list entry' }
    $rsSummary = @($entries | Where-Object { $_.name -eq $rsName }) | Select-Object -First 1
    if (-not $rsSummary) {
        # A declared ruleset that no longer EXISTS is drift, not a verification failure —
        # treat it the same as "disabled" so it reports as DRIFT (exit 1), not exit 2.
        $rsActualActive = $false
    } else {
        $rsEnforcement = Get-RequiredField $rsSummary 'enforcement' "the ruleset list entry '$rsName'"
        $rsId = Get-RequiredField $rsSummary 'id' "the ruleset list entry '$rsName'"
        $rsActualActive = ($rsEnforcement -eq 'active')
        $rsDetailRaw = & gh api "repos/$Repo/rulesets/$rsId" 2>&1
        $rsDetailExit = $LASTEXITCODE
        if ($rsDetailExit -ne 0) {
            $txt = ($rsDetailRaw | ForEach-Object { "$_" }) -join ' '
            Write-Host "::error::required-contexts drift-guard: could not read ruleset '$rsName' (id $rsId) — gh error: $($txt.Substring(0,[Math]::Min(160,$txt.Length))) (exit 2, NOT in-sync)."
            exit 2
        }
        try {
            $rsDetail = ($rsDetailRaw | ForEach-Object { "$_" }) -join "`n" | ConvertFrom-Json
        } catch {
            Write-Host "::error::required-contexts drift-guard: ruleset detail payload unparseable ($($_.Exception.Message)) — cannot verify (exit 2)."
            exit 2
        }
        $rsRules = Get-RequiredField $rsDetail 'rules' "ruleset '$rsName'"
        foreach ($rule in $rsRules) { $null = Get-RequiredField $rule 'type' "a rule of ruleset '$rsName'" }
        # t/728: the ruleset's required_status_checks (context + integration_id), for the App-pin comparison.
        $rulesetPinChecked = $true
        $rsRscRule = @($rsRules | Where-Object { $_.type -eq 'required_status_checks' }) | Select-Object -First 1
        if ($rsRscRule) {
            $rscParameters = Get-RequiredField $rsRscRule 'parameters' 'the required_status_checks rule'
            $rscList = Get-RequiredField $rscParameters 'required_status_checks' 'the required_status_checks rule'
            # A missing integration_id is real: GitHub leaves it out when any App may post the check (pin drift).
            $rulesetPinEntries = @($rscList | ForEach-Object {
                    [PSCustomObject]@{ context = (Get-RequiredField $_ 'context' 'a ruleset required check'); integration_id = (Get-Field $_ 'integration_id') }
                })
        }
        $csRule = @($rsRules | Where-Object { $_.type -eq 'code_scanning' }) | Select-Object -First 1
        if ($csRule) {
            $csRuleParameters = Get-RequiredField $csRule 'parameters' 'the code_scanning rule'
            $csTools = Get-RequiredField $csRuleParameters 'code_scanning_tools' 'the code_scanning rule'
            foreach ($entry in $csTools) {
                foreach ($field in 'tool', 'security_alerts_threshold', 'alerts_threshold') { $null = Get-RequiredField $entry $field 'a code_scanning_tools entry' }
            }
            $csParams = @($csTools | Where-Object { $_.tool -eq $rsExpectedTool }) | Select-Object -First 1
            if (-not $csParams) { $csParams = @($csTools) | Select-Object -First 1 }
            if ($csParams) {
                $rsActualTool = $csParams.tool
                $rsActualSecurityAlertsThreshold = $csParams.security_alerts_threshold
                $rsActualAlertsThreshold = $csParams.alerts_threshold
            }
        }
    }
}
$rsVerdict = Get-RulesetAlertGatingVerdict -ExpectedActive $rsExpectedActive -ActualActive $rsActualActive `
    -ExpectedTool $rsExpectedTool -ExpectedSecurityAlertsThreshold $rsExpectedSecurityAlertsThreshold -ExpectedAlertsThreshold $rsExpectedAlertsThreshold `
    -ActualTool $rsActualTool -ActualSecurityAlertsThreshold $rsActualSecurityAlertsThreshold -ActualAlertsThreshold $rsActualAlertsThreshold

# ── Compare ──────────────────────────────────────────────────────────────────
$v = Get-RequiredContextsDriftVerdict -Ssot $ssotContexts -Api $apiContexts -SsotStrict $ssotStrict -ApiStrict $apiStrict -SsotEnforceAdmins $ssotEnforceAdmins -ApiEnforceAdmins $apiEnforceAdmins
Write-Host "SSOT:  $([string]::Join(', ', ($ssotContexts | Sort-Object))) $(if (-not $PublicRead) { " | strict=$ssotStrict" }) | enforce_admins=$ssotEnforceAdmins"
Write-Host "API:   $([string]::Join(', ', ($apiContexts | Sort-Object))) $(if (-not $PublicRead) { " | strict=$apiStrict" }) | enforce_admins=$apiEnforceAdmins"
if ($rsVerdict.ActiveChecked -or $rsVerdict.CodeScanningRuleChecked) {
    Write-Host "RULESET '$rsName': expected active=$rsExpectedActive tool=$rsExpectedTool/$rsExpectedSecurityAlertsThreshold/$rsExpectedAlertsThreshold | live active=$rsActualActive tool=$rsActualTool/$rsActualSecurityAlertsThreshold/$rsActualAlertsThreshold"
}
$pinVerdict = Get-RequiredContextsAppPinVerdict -Ssot $ssotPinEntries -Classic $apiChecks -Ruleset $rulesetPinEntries -RulesetChecked $rulesetPinChecked
if ($v.InSync -and $rsVerdict.InSync -and $pinVerdict.InSync) {
    $compared = if ($PublicRead) { 'what GitHub publishes about branch protection; strict was not compared' } else { 'live branch protection' }
    Write-Host "required-contexts drift-guard: IN SYNC — SSOT matches $compared."
    exit 0
}
if ($v.MissingFromApi.Count -gt 0) {
    Write-Host "::error::required-contexts drift-guard: SSOT lists context(s) NOT required by branch protection (stale SSOT over-claims): $([string]::Join(', ', $v.MissingFromApi)) — update the SSOT or branch protection."
}
if ($v.MissingFromSsot.Count -gt 0) {
    Write-Host "::error::required-contexts drift-guard: branch protection requires context(s) MISSING from the SSOT (SSOT under-claims — the lint won't guard them): $([string]::Join(', ', $v.MissingFromSsot)) — add them to $SsotPath."
}
if (-not $v.StrictInSync) {
    # Anomaly direction matters (SO e/227#27): the SSOT's declared expectation is `false`, so
    # `strict: true` live is the regression to name explicitly — not a bare "values differ".
    $regressionNote = if ($apiStrict -and -not $ssotStrict) {
        " — live `strict: true` is a REGRESSION from the expected `false` (a busy main can flip a PR behind mid-check; see docs/shared-tree-divergence.md)."
    } else {
        ''
    }
    Write-Host "::error::required-contexts drift-guard: 'strict' mismatch — SSOT expects $ssotStrict, branch protection has $apiStrict.$regressionNote"
}
if (-not $v.EnforceAdminsInSync) {
    # Anomaly direction (SO e/227#27, same discipline as strict): the SSOT's declared expectation
    # is `true`, so `enforce_admins: false` live is the regression to name explicitly — this is
    # the setting that currently substitutes for two inert feedback rules (root AGENTS.md, t/3695).
    $eaRegressionNote = if ((-not $apiEnforceAdmins) -and $ssotEnforceAdmins) {
        " — live `enforce_admins: false` is a REGRESSION from the expected `true` (this silently re-opens the merge-on-untested-head and joint-gv auto-merge-stranding incident classes; see docs/pr-landing.md Pre-Self-Merge Verification, t/3695)."
    } else {
        ''
    }
    Write-Host "::error::required-contexts drift-guard: 'enforce_admins' mismatch — SSOT expects $ssotEnforceAdmins, branch protection has $apiEnforceAdmins.$eaRegressionNote"
}
foreach ($pinProblem in $pinVerdict.Problems) {
    Write-Host "::error::required-contexts drift-guard: App pin drift (t/728) — $pinProblem. A required check pinned to any source can be satisfied by any workflow job that posts the same name."
}
if (-not $rsVerdict.ActiveInSync) {
    Write-Host "::error::required-contexts drift-guard: ruleset '$rsName' enforcement mismatch — expected active=$rsExpectedActive, live active=$rsActualActive. Alert-gating lives ONLY in this ruleset's code_scanning rule (not classic protection) — see deploy/azure/runbooks/merge-queue-switch.md Coupling warning (t/4567 C2)."
}
if (-not $rsVerdict.CodeScanningRuleInSync) {
    Write-Host "::error::required-contexts drift-guard: ruleset '$rsName' code_scanning rule mismatch — expected tool=$rsExpectedTool/$rsExpectedSecurityAlertsThreshold/$rsExpectedAlertsThreshold, live tool=$rsActualTool/$rsActualSecurityAlertsThreshold/$rsActualAlertsThreshold (ActualToolPresent=$($rsVerdict.ActualToolPresent)). This is the alert-gating rule itself — a mismatch means new high-severity CodeQL alerts may merge unblocked (t/4567 C2)."
}
exit 1
