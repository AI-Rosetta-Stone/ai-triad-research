<#
.SYNOPSIS
    Post-deploy warn-only check: does prod serve the same image digest as staging?
    (t/4194 prevention item 3.)

.DESCRIPTION
    The 10-12/10-13 incidents left staging pinned to a stale (pre-org-move) image for days with
    nobody noticing, because nothing ever compared the two. This is deliberately WARN-ONLY, never
    failing the deploy: a skew is sometimes intentional (e.g. staging mid-promotion, or holding back
    a risky change) — the job here is to make a silent skew visible, not to force the two to match.

    `Get-ServingImage` and `Get-DigestParityVerdict` are pure (no Azure calls), split out for Pester
    testing. `Test-ProdStagingDigestParity` is the impure wrapper that queries both container apps
    live and feeds the SERVING revisions' images into the predicate.

    t/4399: compare what each app SERVES (the revision(s) its ingress traffic routes to), never
    `properties.template` (the app's desired template). deploy-azure.yml's Bicep apply writes prod's
    image into the staging template while `trafficPinRevisionNameStaging` keeps staging traffic on
    its previous revision, so a template read reported PARITY-OK after every prod deploy no matter
    what staging served — blind to the exact t/4194 shape (template current, traffic pinned old).

    Gate verdict (t/4496, operations/devops/GateVerdict.ps1): the step reports one of three verdicts
    in its step summary and as step outputs (gate=, verdict=, reason=):
      PASS (match): same digest -> a plain GATE-VERDICT line, exit 0.
      FAIL (mismatch): different digests -> ::warning:: annotation, exit 0 (never blocks the deploy).
      GATE-UNREADABLE: an az read failed (403, 404, auth) or the serving image can't be resolved
        (e.g. a traffic split across images) -> ::warning:: with the classified reason, exit 0.
        Not a pass: before t/4496 this looked the same in CI as a clean run (t/4390 class).

.PARAMETER SuppressAnnotations
    When set, emits plain GATE-VERDICT lines instead of ::warning:: workflow annotations. Use in test
    subprocess calls to avoid polluting the CI log with annotations that look like real drift.
#>
[CmdletBinding()]
param(
    [string]$ProdApp = 'taxonomy-editor',
    [string]$StagingApp = 'taxonomy-editor-staging',
    [string]$ResourceGroup = 'ai-triad',
    [switch]$SuppressAnnotations
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'GateVerdict.ps1')

$script:DigestParityGateName = 'prod-staging-digest-parity'

<#
.SYNOPSIS
    Pure resolver (t/4399): which image does an app SERVE? Takes the app's ingress traffic entries
    (`properties.configuration.ingress.traffic`), its `latestRevisionName`, and a revision -> image
    map, and returns @{ Image; Revisions; Reason }. `Image` is $null — UNKNOWN, never a guess — when:
      - no traffic entry has weight > 0;
      - a weighted entry's revision can't be named or has no image in the map;
      - traffic is split across revisions serving DIFFERENT images (a split is its own outcome; a
        split across revisions on the same image resolves to that image).
    A `latestRevision: true` entry resolves to `latestRevisionName`.
#>
function Get-ServingImage {
    param(
        [object[]]$Traffic,
        [string]$LatestRevisionName,
        [hashtable]$RevisionImages
    )
    $weighted = @($Traffic | Where-Object { $_ -and [int]$_.weight -gt 0 })
    if ($weighted.Count -eq 0) {
        return [PSCustomObject]@{ Image = $null; Revisions = @(); Reason = 'no ingress traffic entry has weight > 0' }
    }
    $served = [System.Collections.Generic.List[object]]::new()
    foreach ($t in $weighted) {
        $hasLatest = $t.PSObject.Properties.Name -contains 'latestRevision' -and $t.latestRevision
        $hasName = $t.PSObject.Properties.Name -contains 'revisionName' -and $t.revisionName
        $rev = if ($hasName) { [string]$t.revisionName } elseif ($hasLatest) { $LatestRevisionName } else { $null }
        if ([string]::IsNullOrWhiteSpace($rev)) {
            return [PSCustomObject]@{ Image = $null; Revisions = @(); Reason = "a weighted traffic entry (weight $($t.weight)) names no revision" }
        }
        $img = if ($RevisionImages -and $RevisionImages.ContainsKey($rev)) { [string]$RevisionImages[$rev] } else { '' }
        if ([string]::IsNullOrWhiteSpace($img)) {
            return [PSCustomObject]@{ Image = $null; Revisions = @($rev); Reason = "could not resolve the image of serving revision '$rev'" }
        }
        $served.Add([PSCustomObject]@{ Revision = $rev; Weight = [int]$t.weight; Image = $img })
    }
    $revs = @($served | ForEach-Object { "$($_.Revision)=$($_.Weight)%" })
    $images = @($served | ForEach-Object { $_.Image } | Sort-Object -Unique)
    if ($images.Count -gt 1) {
        $detail = ($served | ForEach-Object { "$($_.Revision)=$($_.Weight)% $($_.Image)" }) -join '; '
        return [PSCustomObject]@{ Image = $null; Revisions = $revs; Reason = "traffic is split across revisions serving different images ($detail)" }
    }
    return [PSCustomObject]@{ Image = $images[0]; Revisions = $revs; Reason = $null }
}

<#
.SYNOPSIS
    Pure predicate: given the two apps' SERVING image strings, decide match/mismatch. No Azure calls
    — the CLI wrapper below does the live query and passes the results in. An empty/null digest for
    either side means "could not determine" (e.g. app doesn't exist, az call failed, or a traffic
    split — see Get-ServingImage) and is reported as its own outcome, never silently read as a match.
    The optional revision/reason strings only enrich the message.
#>
function Get-DigestParityVerdict {
    param(
        [string]$ProdImage,
        [string]$StagingImage,
        [string]$ProdRevisions = '',
        [string]$StagingRevisions = '',
        [string]$ProdReason = '',
        [string]$StagingReason = ''
    )
    $prodLabel = if ($ProdRevisions) { "prod [$ProdRevisions]" } else { 'prod' }
    $stagingLabel = if ($StagingRevisions) { "staging [$StagingRevisions]" } else { 'staging' }
    if ([string]::IsNullOrWhiteSpace($ProdImage) -or [string]::IsNullOrWhiteSpace($StagingImage)) {
        $why = @(
            if ($ProdReason) { "prod: $ProdReason" }
            if ($StagingReason) { "staging: $StagingReason" }
        ) -join '; '
        $whySuffix = if ($why) { " ($why)" } else { '' }
        return [PSCustomObject]@{
            Match        = $false
            Determinable = $false
            ProdImage    = $ProdImage
            StagingImage = $StagingImage
            Message      = "Could not determine one or both serving images ($prodLabel='$ProdImage' $stagingLabel='$StagingImage')$whySuffix — parity UNKNOWN, not a confirmed match."
        }
    }
    $match = ($ProdImage -eq $StagingImage)
    $msg = if ($match) {
        "Prod and staging serve the same image: $ProdImage ($prodLabel, $stagingLabel)"
    } else {
        "Prod ($ProdImage, $prodLabel) and staging ($StagingImage, $stagingLabel) serve DIFFERENT images. If intentional (staging mid-promotion, or deliberately holding a risky change), no action needed — otherwise staging is stale (t/4194 class)."
    }
    return [PSCustomObject]@{
        Match        = $match
        Determinable = $true
        ProdImage    = $ProdImage
        StagingImage = $StagingImage
        Message      = $msg
    }
}

function Test-DeployShaFormat {
    param([string]$Sha)
    return [bool]($Sha -cmatch '^[0-9a-f]{7,40}$')
}

<#
.SYNOPSIS
    Pure predicate (t/2958): direction of a serving skew. A digest mismatch alone is not an alert:
    staging AHEAD of prod is the normal between-releases state (staging deploys first, prod promotes
    later) and must stay silent; only behind-prod or diverged histories alert. No Azure and no git
    calls -- the merge-base test is injected, same pattern as Get-StagingCurrentDeployComparison.

    `git merge-base --is-ancestor $ProdDeploySha $StagingDeploySha` answers "is prod's deployed commit
    in staging's history": exit 0 -> staging is AHEAD (silent); exit 1 -> behind OR diverged (both
    alert, and the alert does not need to tell them apart); anything else (128: a SHA does not resolve
    in this checkout) -> undeterminable. Missing SHAs are undeterminable too -- fail closed, never a
    silent pass of a real skew.
#>
function Get-ParityDirectionVerdict {
    param(
        [string]$ProdDeploySha = '',
        [string]$StagingDeploySha = '',
        [string]$ProdReason = '',
        [string]$StagingReason = '',
        [scriptblock]$GitMergeBaseFn
    )
    $result = [PSCustomObject]@{
        Direction        = 'undeterminable'
        Message          = ''
        ProdDeploySha    = $ProdDeploySha
        StagingDeploySha = $StagingDeploySha
    }
    if ([string]::IsNullOrWhiteSpace($ProdDeploySha) -or [string]::IsNullOrWhiteSpace($StagingDeploySha)) {
        $missing = @()
        $details = @()
        if ([string]::IsNullOrWhiteSpace($ProdDeploySha)) {
            $missing += 'prod'
            if ($ProdReason) { $details += "prod: $ProdReason" }
        }
        if ([string]::IsNullOrWhiteSpace($StagingDeploySha)) {
            $missing += 'staging'
            if ($StagingReason) { $details += "staging: $StagingReason" }
        }
        $detailSuffix = if ($details.Count) { " ($($details -join '; '))" } else { '' }
        $result.Message = "direction UNDETERMINABLE: DEPLOY_SHA missing for $($missing -join ' and ')$detailSuffix -- failing closed, never a silent pass."
        return $result
    }
    if (-not $GitMergeBaseFn) {
        $result.Message = 'direction UNDETERMINABLE: no merge-base function supplied -- failing closed.'
        return $result
    }
    if ($ProdDeploySha -eq $StagingDeploySha) {
        $result.Direction = 'equal'
        $result.Message = "prod and staging are on the same DEPLOY_SHA ($ProdDeploySha)."
        return $result
    }
    $exit = & $GitMergeBaseFn $ProdDeploySha $StagingDeploySha
    if ($exit -eq 0) {
        $result.Direction = 'ahead'
        $result.Message = "staging is AHEAD of prod (prod's DEPLOY_SHA $ProdDeploySha is an ancestor of staging's $StagingDeploySha) -- the normal between-releases state; silent per t/2958."
    } elseif ($exit -eq 1) {
        $result.Direction = 'behind-or-divergent'
        $result.Message = "staging is BEHIND prod or the histories DIVERGED (prod's DEPLOY_SHA $ProdDeploySha is not an ancestor of staging's $StagingDeploySha) -- alerting per t/2958."
    } else {
        $result.Message = "direction UNDETERMINABLE: merge-base exited $exit (a SHA does not resolve in this checkout) -- failing closed."
    }
    return $result
}

<#
.SYNOPSIS
    Pure (t/4496): map a Get-DigestParityVerdict result onto the three-state gate verdict.
    Determinable=false is GATE-UNREADABLE (no verdict), never PASS: that is the t/4390 class, where a
    gate that could not read its target looked the same as a clean run.
#>
function ConvertTo-DigestParityGateVerdict {
    param([Parameter(Mandatory)] [pscustomobject] $ParityVerdict)
    $state = if (-not $ParityVerdict.Determinable) { 'GATE-UNREADABLE' }
             elseif ($ParityVerdict.Match) { 'PASS' }
             else { 'FAIL' }
    return New-GateVerdict -Gate $script:DigestParityGateName -Verdict $state -Reason $ParityVerdict.Message
}

<#
.SYNOPSIS
    The one az boundary: run az, return @{ ExitCode; Stdout; Stderr }. Stderr is KEPT (it used to go
    to 2>$null), so a 403 / 404 / auth failure reaches the GATE-UNREADABLE reason. Mocked in tests.
#>
function Invoke-AzCapture {
    param([Parameter(Mandatory)] [string[]] $AzArgs)
    $raw = @(& az @AzArgs 2>&1)
    $code = $LASTEXITCODE
    $err = @($raw | Where-Object { $_ -is [System.Management.Automation.ErrorRecord] } | ForEach-Object { $_.ToString() })
    $out = @($raw | Where-Object { $_ -isnot [System.Management.Automation.ErrorRecord] } | ForEach-Object { [string]$_ })
    return [PSCustomObject]@{ ExitCode = $code; Stdout = ($out -join "`n"); Stderr = ($err -join "`n") }
}

function Test-ProdStagingDigestParity {
    param(
        [string]$ProdApp,
        [string]$StagingApp,
        [string]$ResourceGroup,
        [switch]$SuppressAnnotations
    )
    # Live query: the app's ingress traffic + latestRevisionName, then each weighted revision's own
    # image. Any az failure yields Image=$null with a classified reason (Get-GateReadFailureReason),
    # which the predicate reports as UNKNOWN and the gate verdict as GATE-UNREADABLE.
    function Get-LiveServingImage([string]$App) {
        try {
            $show = Invoke-AzCapture -AzArgs @('containerapp', 'show', '-n', $App, '-g', $ResourceGroup,
                '--query', '{traffic: properties.configuration.ingress.traffic, latest: properties.latestRevisionName}', '-o', 'json')
            if ($show.ExitCode -ne 0 -or [string]::IsNullOrWhiteSpace($show.Stdout)) {
                $why = Get-GateReadFailureReason -ErrorText $show.Stderr
                return [PSCustomObject]@{ Image = $null; Revisions = @(); Reason = "az containerapp show failed for '$App' (exit $($show.ExitCode)): $why" }
            }
            # Not `$app`: PowerShell names are case-insensitive, so it would overwrite [string]$App.
            $info = $show.Stdout | ConvertFrom-Json
            $traffic = @($info.traffic)
            $images = @{}
            $revisionReadErrors = [System.Collections.Generic.List[string]]::new()
            foreach ($t in $traffic) {
                if (-not $t -or [int]$t.weight -le 0) { continue }
                $hasName = $t.PSObject.Properties.Name -contains 'revisionName' -and $t.revisionName
                $rev = if ($hasName) { [string]$t.revisionName } else { [string]$info.latest }
                if ([string]::IsNullOrWhiteSpace($rev) -or $images.ContainsKey($rev)) { continue }
                $revShow = Invoke-AzCapture -AzArgs @('containerapp', 'revision', 'show', '-n', $App, '-g', $ResourceGroup,
                    '--revision', $rev, '--query', 'properties.template.containers[0].image', '-o', 'tsv')
                if ($revShow.ExitCode -eq 0 -and -not [string]::IsNullOrWhiteSpace($revShow.Stdout)) {
                    $images[$rev] = $revShow.Stdout.Trim()
                } else {
                    $revisionReadErrors.Add("az containerapp revision show '$rev' failed (exit $($revShow.ExitCode)): $(Get-GateReadFailureReason -ErrorText $revShow.Stderr)")
                }
            }
            $serving = Get-ServingImage -Traffic $traffic -LatestRevisionName ([string]$info.latest) -RevisionImages $images
            if ($null -eq $serving.Image -and $revisionReadErrors.Count -gt 0) {
                $serving.Reason = "$($serving.Reason); $($revisionReadErrors -join '; ')"
            }
            return $serving
        } catch {
            return [PSCustomObject]@{ Image = $null; Revisions = @(); Reason = "live query for '$App' threw: $(Get-GateReadFailureReason -ErrorText $_.Exception.Message)" }
        }
    }
    # t/2958: an app's deployed DEPLOY_SHA, read from its highest-traffic-weight ACTIVE revision --
    # the revision that actually SERVES, not the app template (t/4399's lesson: the template can lag
    # a traffic pin). Same top-active-weight rule as Get-StagingCurrentDeployComparison.
    function Get-LiveDeploySha([string]$App) {
        try {
            $list = Invoke-AzCapture -AzArgs @('containerapp', 'revision', 'list', '-n', $App, '-g', $ResourceGroup,
                '--query', '[?properties.active].[name, properties.trafficWeight]', '-o', 'tsv')
            if ($list.ExitCode -ne 0) {
                return [PSCustomObject]@{ Sha = ''; Reason = "az containerapp revision list failed for '$App' (exit $($list.ExitCode)): $(Get-GateReadFailureReason -ErrorText $list.Stderr)" }
            }
            # tsv lines are "<revisionName><TAB><trafficWeight>"; anything without a tab (an az
            # warning line, the containerapp-extension banner) is not a revision row.
            $lines = @($list.Stdout -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ -match "`t" })
            if ($lines.Count -eq 0) {
                return [PSCustomObject]@{ Sha = ''; Reason = "no active revision for '$App'" }
            }
            $best = $null; $bestWeight = -1
            foreach ($line in $lines) {
                $parts = $line -split "`t"
                $w = 0
                if ($parts.Count -ge 2) { [void][int]::TryParse($parts[1].Trim(), [ref]$w) }
                if ($w -gt $bestWeight) { $bestWeight = $w; $best = $parts[0].Trim() }
            }
            $show = Invoke-AzCapture -AzArgs @('containerapp', 'revision', 'show', '-n', $App, '-g', $ResourceGroup,
                '--revision', $best, '--query', 'properties.template.containers[0].env', '-o', 'json')
            if ($show.ExitCode -ne 0) {
                return [PSCustomObject]@{ Sha = ''; Reason = "az containerapp revision show '$best' failed for '$App' (exit $($show.ExitCode)): $(Get-GateReadFailureReason -ErrorText $show.Stderr)" }
            }
            try {
                $envVars = @($show.Stdout | ConvertFrom-Json)
            } catch {
                return [PSCustomObject]@{ Sha = ''; Reason = "serving revision '$best' env for '$App' did not parse: $(Get-GateReadFailureReason -ErrorText $_.Exception.Message)" }
            }
            $shaVar = @($envVars | Where-Object { $_.name -eq 'DEPLOY_SHA' })
            if ($shaVar.Count -eq 0) {
                return [PSCustomObject]@{ Sha = ''; Reason = "serving revision '$best' of '$App' has no DEPLOY_SHA env var" }
            }
            $sha = [string]$shaVar[0].value
            if (-not (Test-DeployShaFormat -Sha $sha)) {
                return [PSCustomObject]@{ Sha = ''; Reason = 'DEPLOY_SHA does not match the expected lowercase Git SHA format' }
            }
            return [PSCustomObject]@{ Sha = $sha; Reason = $null }
        } catch {
            return [PSCustomObject]@{ Sha = ''; Reason = "live DEPLOY_SHA query for '$App' threw: $(Get-GateReadFailureReason -ErrorText $_.Exception.Message)" }
        }
    }
    $prod = Get-LiveServingImage $ProdApp
    $staging = Get-LiveServingImage $StagingApp
    $verdict = Get-DigestParityVerdict -ProdImage $prod.Image -StagingImage $staging.Image `
        -ProdRevisions ($prod.Revisions -join ', ') -StagingRevisions ($staging.Revisions -join ', ') `
        -ProdReason ([string]$prod.Reason) -StagingReason ([string]$staging.Reason)
    # Step summary + step outputs (gate=, verdict=, reason=) + one console/annotation line.
    $gateVerdict = ConvertTo-DigestParityGateVerdict -ParityVerdict $verdict
    Write-GateVerdict -Verdict $gateVerdict -SuppressAnnotations:$SuppressAnnotations
    # t/2958: direction of any skew -- digest mismatch alone is not the alert; staging-ahead is the
    # normal between-releases state. The merge-base fn resets $LASTEXITCODE right after capturing it
    # (t/4252 pattern: a native command's exit code must not leak into the step's reported result).
    $prodSha = Get-LiveDeploySha $ProdApp
    $stagingSha = Get-LiveDeploySha $StagingApp
    $direction = Get-ParityDirectionVerdict -ProdDeploySha $prodSha.Sha -StagingDeploySha $stagingSha.Sha `
        -ProdReason ([string]$prodSha.Reason) -StagingReason ([string]$stagingSha.Reason) -GitMergeBaseFn {
        param($Ancestor, $Descendant)
        git merge-base --is-ancestor $Ancestor $Descendant 2>$null
        $code = $LASTEXITCODE
        $global:LASTEXITCODE = 0
        $code
    }
    # t/2958 review (p/584#13): the fail-closed path -- differing digests with an undeterminable direction --
    # gets a WARN naming the reason (missing DEPLOY_SHA / merge-base exit), so the run log says why the
    # skew issue opened even though the direction could not be determined.
    if ((-not $verdict.Match) -and ($direction.Direction -eq 'undeterminable')) {
        Write-Warning "t/2958: staging/prod parity direction UNDETERMINABLE with differing digests: $($direction.Message) — the skew issue opens fail-closed."
    }
    # Additive: callers that read .Determinable / .Match / .Message (health-monitor.yml) are unchanged.
    $verdict | Add-Member -NotePropertyName GateVerdict -NotePropertyValue $gateVerdict.Verdict -Force
    $verdict | Add-Member -NotePropertyName Direction -NotePropertyValue $direction.Direction -Force
    $verdict | Add-Member -NotePropertyName DirectionMessage -NotePropertyValue $direction.Message -Force
    $verdict | Add-Member -NotePropertyName ProdDeploySha -NotePropertyValue $prodSha.Sha -Force
    $verdict | Add-Member -NotePropertyName StagingDeploySha -NotePropertyValue $stagingSha.Sha -Force
    return $verdict
}

if ($MyInvocation.InvocationName -ne '.') {
    Test-ProdStagingDigestParity -ProdApp $ProdApp -StagingApp $StagingApp -ResourceGroup $ResourceGroup `
        -SuppressAnnotations:$SuppressAnnotations | Out-Null
}
