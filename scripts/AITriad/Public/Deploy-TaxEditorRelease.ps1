# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Version 7.0

function Deploy-TaxEditorRelease {
    <#
    .SYNOPSIS
        Takes a commit through CI, the container build, the automatic staging deploy and (when asked) the
        production deploy, to a verified, serving revision. Deterministic: no model in the loop.
    .DESCRIPTION
        The build-and-deploy guide (deploy/azure/runbooks/azure-build-and-deploy-guide.md) as code. It
        orchestrates the workflows that hold the real gates (container.yml, deploy-staging.yml,
        deploy-azure.yml), watches them with two clocks per wait (a hard budget and a no-progress timeout,
        both from Data/release-step-durations.json), and verifies every result from outside: the registry
        tag, /health buildSha, /readyz, the per-category smoke, the serving revision.

        It makes zero LLM or AI API calls. Every case the rules don't cover fails closed with an actionable
        error and a report in the docs/error-diagnosis-format.md shape.

        Rules it never breaks:
        - It never deploys by az containerapp update, az deployment group create or Deploy-TaxEditorImage.
          Its only Azure write is the explicit -Rollback, through operations/devops/Invoke-GatedRollback.ps1.
        - A refused gate is final. -Force suppresses confirmation prompts only; it never bypasses a gate.
        - Each workflow is dispatched once. An existing run for the same SHA is adopted, a dispatch is
          recorded in the state file before it is sent, and -Resume re-attaches instead of re-dispatching.
        - Production needs the TL's go (PI delegation D-92) on the exact SHA: an interactive confirmation, or -Confirm:$false
          with -ApprovedBy in a non-interactive host. (D-92: prod deploys are auto-approved in GitHub; the per-release go moved from the PI to the TL.)
        - It never cancels a production run. Hung CI and builds (idempotent) are cancelled and re-run at
          most twice; a hung staging deploy only before its traffic steps, once.

        Exit codes ($LASTEXITCODE): 0 succeeded, 2 gate refused or rolled back, 3 stalled, 4 rate-limited
        (the result carries RetryAfter), 5 precondition, 6 incident, 7 transient (a network or GitHub read
        failed after its bounded retries: nothing was judged, re-run with -Resume), 1 cancelled or unknown.
    .PARAMETER Sha
        The commit to release, 7-40 hex (resolved to 40 and echoed). Default: origin/main's tip after any
        -WaitForPullRequest waits. Required for -Target Production.
    .PARAMETER WaitForPullRequest
        PR numbers to wait for (merged = success). Never enqueues, merges or pushes; reports merge-queue
        ejection, armed-not-queued and AWAITING_CHECKS stalls with evidence.
    .PARAMETER AllowClosedUnmerged
        Treat a PR closed without merging as ignorable instead of an error.
    .PARAMETER PullRequestTimeout
        How long to wait for the PRs. Default 4 hours.
    .PARAMETER Target
        Staging (default; stop once staging is verified) or Production.
    .PARAMETER ApprovedBy
        Who gave the production go on this SHA: the TL (PI delegation D-92), or whoever the TL named. Required with -Confirm:$false; recorded in the run log. Not validated against any name.
    .PARAMETER Ticket
        A ticket key (t/N). The final report is written as a ticket-comment file to post there.
    .PARAMETER Go
        Production only. The TL's go (PI delegation D-92), as a reference that records it (a ticket comment or ping, for example
        't/946#9') followed by the exact 40-character SHA being deployed. The text must START with t/N#M and
        contain the lower-case SHA; a go that names another SHA, an abbreviated SHA, no SHA or does not start with
        t/N#M is refused, so the go that is recorded ties the deploy to the go given on that SHA. A go is per
        deploy: it is sent to deploy-azure.yml as go_ref (t/949: the workflow refuses a production dispatch whose
        go_ref is empty or does not follow the same rule, and writes it to the run summary), recorded in the
        result and the report, and never persisted.
        -Go is a RECORD, not an authorisation: the cmdlet and the workflow check that the text names this SHA, and
        cannot check that the TL really gave the go or who is calling it.
    .PARAMETER VerdictPath
        Overrides where the what-if verdict is read from. Default:
        <LocalApplicationData>/AITriad/deploy-verdicts/whatif-<sha>.json (DeployAzure's contract v1, t/947).
        It is refused when it sits inside a git working tree. The verdict is required only when something
        under deploy/ or .github/ changed since prod's buildSha, and the gate fails closed when it is missing,
        stale (older than 24 h, or made against a prod SHA that is no longer serving), for another SHA, not a clean
        PASS, or not mode 'live'. The verdict file is UNSIGNED: anyone who can write that folder can write a PASS,
        so it guards against mistakes (a stale or wrong what-if), not against a hostile caller.
    .PARAMETER IgnoreOrphanRun
        Production only (t/1543). The id of ONE orphaned "Deploy to Azure" run that the production preflight (D1) would otherwise wait on
        for ever: a run GitHub left queued with no jobs after an outage, which cannot be cancelled. It is accepted only when that run is a
        production deploy run, was created more than 30 minutes ago, has 0 jobs, and the tool's own cancel and force-cancel of it did not
        clear it (if the cancel works the run is simply gone and nothing is ignored). A run that fails a condition is a Stop naming the
        condition. Every other in-flight prod run still blocks D1. The orphan is logged with a WARN and recorded in the result
        (IgnoredOrphanRun), the report and the ticket comment. It is never a general skip of D1.
    .PARAMETER EnvBaselineTaken
        Confirms the guide §5.1 container env baseline was taken (needed when the release touches
        deploy/env wiring and the host is non-interactive). This is an ATTESTATION by a person (guide §5.1), not
        something the cmdlet checks: it is recorded in the result (`Attestations`), the printed report and the
        ticket comment.
    .PARAMETER SerializeCanaryPassed
        Confirms the serialize canary passed on staging (needed when the release touches the serialize path).
        An attestation by a person, recorded the same way as -EnvBaselineTaken.
    .PARAMETER Progress
        Show two-level progress (step, then what is happening inside it). Off by default.
    .PARAMETER Resume
        Reload the state file and re-attach to the runs it lists. Never dispatches a second time.
    .PARAMETER StatePath
        The state file. Default: $env:LOCALAPPDATA/AITriad/release/<sha>.json (Linux: ~/.local/state/aitriad/release).
    .PARAMETER DetachAfterTrafficShift
        Production: return once the deploy job has shifted traffic (AC2) instead of waiting for the soak.
    .PARAMETER RefreshDurations
        Re-measure Data/release-step-durations.json from successful runs and exit.
    .PARAMETER LogPath
        The JSONL run log. Default: next to the state file. Always written.
    .PARAMETER Force
        Suppress confirmation prompts (production still records -ApprovedBy), dispatch ci.yml when no
        trusted CI run exists, and allow a non-main (hotfix) SHA that passes the route check.
    .PARAMETER PassThru
        Return a TaxEditorReleaseResult object.
    .PARAMETER Rollback
        The separate emergency rollback: Invoke-GatedRollback.ps1 to -RevisionName, then a read-back.
    .PARAMETER RevisionName
        The revision to roll back to (the deploy run's "Rollback target").
    .PARAMETER BudgetScale
        Drills only, hidden from tab completion: multiplies every stall budget (0.1 forces an early stall).
        Refused with -Target Production, so a drill can never shorten a production deploy's patience.
    .EXAMPLE
        Deploy-TaxEditorRelease -WhatIf
        Prints the plan for main's tip: SHA, CI, image, staging and prod SHAs, in-flight runs, budgets.
    .EXAMPLE
        Deploy-TaxEditorRelease -WaitForPullRequest 5727 -Progress -Verbose
        Waits for PR 5727 to merge, then takes main's tip to verified staging.
    .EXAMPLE
        Deploy-TaxEditorRelease -Target Production -Sha 8545f57e53d1ec49e731accf0f51d6abb0ee4a83 -Go 't/946#9 go sha 8545f57e53d1ec49e731accf0f51d6abb0ee4a83' -ApprovedBy 'Jeffrey' -Confirm:$false -PassThru
    .EXAMPLE
        Deploy-TaxEditorRelease -Resume
        Re-attaches to the runs of the most recent interrupted release.
    .EXAMPLE
        Deploy-TaxEditorRelease -Rollback -RevisionName taxonomy-editor--deploy-76cbe5f-82921
    .LINK
        Invoke-TaxEditorSmokeTest
    .LINK
        Test-TaxEditorHealth
    .LINK
        Get-TaxEditorRevision
    .LINK
        Get-TaxEditorImage
    .LINK
        Set-TaxEditorKnownGood
    #>
    [CmdletBinding(SupportsShouldProcess, ConfirmImpact = 'High', DefaultParameterSetName = 'Release')]
    [OutputType('TaxEditorReleaseResult')]
    param(
        [Parameter(ParameterSetName = 'Release', Position = 0)]
        [ValidatePattern('^[0-9a-fA-F]{7,40}$')]
        [string]$Sha,

        [Parameter(ParameterSetName = 'Release')]
        [ValidateRange(1, 1000000)]
        [int[]]$WaitForPullRequest,

        [Parameter(ParameterSetName = 'Release')]
        [switch]$AllowClosedUnmerged,

        [Parameter(ParameterSetName = 'Release')]
        [timespan]$PullRequestTimeout = [timespan]::FromHours(4),

        [Parameter(ParameterSetName = 'Release')]
        [ValidateSet('Staging', 'Production')]
        [string]$Target = 'Staging',

        [Parameter(ParameterSetName = 'Release')]
        [Parameter(ParameterSetName = 'Rollback')]
        [string]$ApprovedBy,

        [Parameter(ParameterSetName = 'Release')]
        [Parameter(ParameterSetName = 'Rollback')]
        [ValidatePattern('^t/\d+$')]
        [string]$Ticket,

        [Parameter(ParameterSetName = 'Release')]
        [string]$Go,

        # t/1727: how old the Tech Lead's go comment (the one -Go names) may be at dispatch; older is refused. There is no switch to skip the check.
        [Parameter(ParameterSetName = 'Release')]
        [ValidateRange(0.01, 24)]
        [double]$GoMaxAgeHours = 24,

        [Parameter(ParameterSetName = 'Release')]
        [string]$VerdictPath,

        [Parameter(ParameterSetName = 'Release')]
        [ValidatePattern('^[0-9]{1,20}$')]
        [string]$IgnoreOrphanRun,

        [Parameter(ParameterSetName = 'Release')]
        [switch]$EnvBaselineTaken,

        [Parameter(ParameterSetName = 'Release')]
        [switch]$SerializeCanaryPassed,

        [Parameter(ParameterSetName = 'Release')]
        [switch]$Progress,

        [Parameter(ParameterSetName = 'Release')]
        [switch]$Resume,

        [Parameter(ParameterSetName = 'Release')]
        [string]$StatePath,

        [Parameter(ParameterSetName = 'Release')]
        [switch]$DetachAfterTrafficShift,

        [Parameter(ParameterSetName = 'Refresh', Mandatory)]
        [switch]$RefreshDurations,

        [string]$LogPath,

        [switch]$Force,

        [switch]$PassThru,

        [Parameter(ParameterSetName = 'Rollback', Mandatory)]
        [switch]$Rollback,

        [Parameter(ParameterSetName = 'Rollback', Mandatory)]
        [string]$RevisionName,

        [Parameter(ParameterSetName = 'Release', DontShow)]
        [ValidateRange(0.01, 10)]
        [double]$BudgetScale = 1.0,

        [string]$Repo = 'AI-Rosetta-Stone/ai-triad-research'
    )

    Set-StrictMode -Version Latest
    $ErrorActionPreference = 'Stop'
    if (-not $PSBoundParameters.ContainsKey('InformationAction')) { $InformationPreference = 'Continue' }

    if ($PSCmdlet.ParameterSetName -eq 'Release' -and $Target -eq 'Production' -and $PSBoundParameters.ContainsKey('BudgetScale')) {
        $e = New-ActionableError -Goal 'Release to production' -Problem '-BudgetScale is for staging drills and is refused with -Target Production: a drill must never shorten a production deploy''s patience.' `
            -Location 'Deploy-TaxEditorRelease' -NextSteps @('Remove -BudgetScale') -AsErrorRecord
        $PSCmdlet.ThrowTerminatingError($e)
    }
    # P7: a relative -StatePath, -VerdictPath or -LogPath resolves against the caller's PowerShell location, not the
    # process directory ([System.IO.Path]::GetFullPath uses the latter, which differs after Set-Location).
    # (Plain assignments: Set-Variable honours -WhatIf and would silently skip them, handoff trap 1.)
    if ($StatePath) { $StatePath = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($StatePath) }
    if ($VerdictPath) { $VerdictPath = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($VerdictPath) }
    if ($LogPath) { $LogPath = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($LogPath) }
    $codeRoot = Get-CodeRoot
    $dataDir = Join-Path $script:ModuleRoot 'Data'
    if (-not (Test-Path -LiteralPath $dataDir)) { $dataDir = Join-Path $codeRoot 'scripts' 'AITriad' 'Data' }
    $durationsPath = Join-Path $dataDir 'release-step-durations.json'
    $stateDir = if ($StatePath) { Split-Path -Parent ([System.IO.Path]::GetFullPath($StatePath)) } else { Get-ReleaseStateDirectory }
    $started = Get-ReleaseUtcNow
    if (-not $LogPath) { $LogPath = Join-Path $stateDir ("release-{0:yyyyMMdd-HHmmss}.jsonl" -f $started) }

    $ctx = New-ReleaseContext -Repo $Repo -RepoRoot $codeRoot -Sha $Sha -Target $Target -Ticket $Ticket -Cmdlet $PSCmdlet `
        -BoundConfirm $(if ($PSBoundParameters.ContainsKey('Confirm')) { [bool]$PSBoundParameters['Confirm'] } else { $null }) `
        -WhatIfMode ([bool]$WhatIfPreference) -ProgressEnabled ([bool]$Progress -and $ProgressPreference -ne 'SilentlyContinue') `
        -VerboseExternal ($VerbosePreference -eq 'Continue') -BudgetScale $BudgetScale -GoMaxAgeHours $GoMaxAgeHours -StateDirectory $stateDir -LogPath $LogPath

    $outcome = 'Unknown'; $stopInfo = $null; $result = $null; $retryAfter = $null
    try {
        $ctx.Facts = Get-ReleaseDeploymentFacts -Path (Join-Path $codeRoot 'deploy' 'azure' 'runbooks' 'deployment-facts.md')
        $ctx.Durations = Get-ReleaseDurationData -Path $durationsPath
        $flakyPath = Join-Path $dataDir 'release-known-flaky.json'
        if (Test-Path -LiteralPath $flakyPath) { $ctx.KnownFlaky = @((Get-Content -Raw -LiteralPath $flakyPath | ConvertFrom-Json -AsHashtable)['entries']) }

        if ($PSCmdlet.ParameterSetName -eq 'Refresh') {
            $ctx.CurrentStep = 'refresh'
            $null = Update-ReleaseStepDuration -Ctx $ctx -Path $durationsPath
            Write-Information "Rewrote $durationsPath" -Tags 'Milestone'
            $outcome = 'Succeeded'
            return
        }
        if ($PSCmdlet.ParameterSetName -eq 'Rollback') {
            $ctx.Target = 'Production'; $ctx.Plan = @([pscustomobject]@{ Key = 'preflight'; Label = 'Rollback' }); $ctx.StepCount = 1; $ctx.CurrentStep = 'rollback'; $ctx.CurrentStepIndex = 1
            $rb = Invoke-ReleaseRollback -Ctx $ctx -RevisionName $RevisionName -ApprovedBy $ApprovedBy
            $ctx.DeployedRevision = $rb.Revision
            Write-Information "Rolled back: $($rb.Revision) carries 100% traffic; prod /health serves $($rb.BuildSha). Tell the PI." -Tags 'Milestone'
            $outcome = 'Succeeded'
            return
        }

        # -Resume: reload the state and the SHA it was releasing.
        if ($Resume) {
            $candidate = $StatePath
            if (-not $candidate) {
                $files = @(Get-ChildItem -LiteralPath $stateDir -Filter '*.json' -File -ErrorAction SilentlyContinue | Where-Object { $_.BaseName -match '^[0-9a-f]{40}$' })
                if ($Sha) { $files = @($files | Where-Object { $_.BaseName.StartsWith($Sha.ToLowerInvariant()) }) }
                $candidate = ($files | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1).FullName
            }
            $loaded = if ($candidate) { Read-ReleaseState -Path $candidate } else { $null }
            if (-not $loaded) {
                throw (New-ReleaseStop -Ctx $ctx -Class Precondition -Goal 'Resume a release' -Problem "No readable state file$(if ($Sha) { " for $Sha" }) in $stateDir." `
                        -NextSteps @('Start the release without -Resume: existing runs for the SHA are adopted, never dispatched twice'))
            }
            $ctx.State = $loaded; $ctx.StatePath = $candidate
            $ctx.Sha = $loaded['sha']
            if (-not $PSBoundParameters.ContainsKey('Target') -and $loaded['target']) { $ctx.Target = $loaded['target'] }
            Write-ReleaseLog -Ctx $ctx -Event 'resume' -Detail "resuming sha $($ctx.Sha) to $($ctx.Target) from $candidate"
        }
        $Target = $ctx.Target
        if ($Target -eq 'Production' -and -not $ctx.Sha) {
            throw (New-ReleaseStop -Ctx $ctx -Class Precondition -Goal 'Release to production' -Problem 'Production needs an explicit -Sha: the go is given on an exact commit.' `
                    -NextSteps @('Pass -Sha <40-character SHA that the go was given for>'))
        }

        $hasPrs = [bool]$WaitForPullRequest -and -not ($Resume -and $ctx.State['sha'])
        $ctx.Plan = Get-ReleasePlanSteps -HasPullRequests $hasPrs -Target $Target -Detach ([bool]$DetachAfterTrafficShift)
        $ctx.StepCount = $ctx.Plan.Count
        $shaLabel = if ($ctx.Sha) { $ctx.Sha.Substring(0, 7) } else { 'main' }
        $ctx.ProgressActivity = "Deploying taxonomy-editor sha-$shaLabel to $Target"

        if ($ctx.WhatIfMode) {
            $plan = Get-ReleaseWhatIfPlan -Ctx $ctx -WaitForPullRequest $WaitForPullRequest -Force:$Force
            Write-ReleasePlan -Plan $plan
            $outcome = 'Succeeded'
            if ($PassThru) { $plan }
            return
        }

        # ── 0. Preflight ──
        $null = Invoke-ReleaseStep -Ctx $ctx -Key 'preflight' -AlwaysRun -Body { param($st) Invoke-ReleasePreflightStep -Ctx $ctx -NeedAzure:($Target -eq 'Production') }

        # ── 1. Pull requests ──
        $merge = @()
        if ($hasPrs) {
            $prData = Invoke-ReleaseStep -Ctx $ctx -Key 'prs' -Body { param($st) Invoke-ReleasePullRequestStep -Ctx $ctx -Numbers $WaitForPullRequest -Timeout $PullRequestTimeout -AllowClosedUnmerged:$AllowClosedUnmerged }
            $merge = @($prData.MergeCommits)
        }

        # ── 2. Resolve ──
        $res = Invoke-ReleaseStep -Ctx $ctx -Key 'resolve' -AlwaysRun -Body { param($st) Invoke-ReleaseResolveStep -Ctx $ctx -RequestedSha $ctx.Sha -MergeCommits $merge -Target $Target -Force:$Force }
        $sha = $res['Sha']
        if ($Sha -and -not $Sha.Equals($sha, [StringComparison]::OrdinalIgnoreCase)) { Write-Information "Resolved -Sha $Sha to $sha" -Tags 'Milestone' }
        $ctx.Sha = $sha
        $ctx.ProgressActivity = "Deploying taxonomy-editor sha-$($sha.Substring(0,7)) to $Target"
        if (-not $ctx.StatePath) { $ctx.StatePath = if ($StatePath) { $StatePath } else { Join-Path $stateDir "$sha.json" } }
        if ($ctx.State['sha'] -and $ctx.State['sha'] -ne $sha) {
            throw (New-ReleaseStop -Ctx $ctx -Class Precondition -Goal 'Resume a release' -Problem "The state file is for $($ctx.State['sha']), not $sha." -NextSteps @('Pass the matching -StatePath, or start without -Resume'))
        }
        if (-not $ctx.State['sha'] -and (Test-Path -LiteralPath $ctx.StatePath)) {
            # A state file for this SHA from an interrupted run: keep its run IDs so nothing is dispatched twice.
            $prior = Read-ReleaseState -Path $ctx.StatePath
            if ($prior -and $prior['steps']) {
                foreach ($k in @('image', 'staging', 'prod', 'ci')) {
                    if ($prior['steps'].ContainsKey($k) -and $prior['steps'][$k]['runId'] -and $prior['steps'][$k]['status'] -ne 'Completed') {
                        $ctx.State['steps'][$k] = $prior['steps'][$k]
                        Write-ReleaseLog -Ctx $ctx -Event 'resume' -Detail "found run $($prior['steps'][$k]['runId']) for step $k in an earlier state file; re-attaching to it" -Warn
                    }
                }
            }
        }
        $ctx.State['sha'] = $sha; $ctx.State['target'] = $Target; $ctx.State['logPath'] = $ctx.LogPath
        Save-ReleaseState -Ctx $ctx

        if ($res['AlreadyServing']) {
            Write-Information "$Target already serves $sha; nothing to do." -Tags 'Milestone'
            $outcome = 'Succeeded'
        }
        else {
            # A production release needs the go that names this exact SHA. Checked here, before the build and the
            # staging deploy, so a missing or wrong go costs nothing; Confirm-ReleaseProductionGo checks it again.
            if ($Target -eq 'Production') {
                $priorProd = Get-ReleaseStepState -Ctx $ctx -Key 'prod'
                if (-not ($priorProd['runId'] -or $priorProd['dispatchedAt'])) { Test-ReleaseGoRef -Ctx $ctx -Sha $sha -GoRef $Go }
            }
            # ── 3. CI ──
            $null = Invoke-ReleaseStep -Ctx $ctx -Key 'ci' -Body { param($st) Invoke-ReleaseCiStep -Ctx $ctx -Sha $sha -StepState $st -Force:$Force }
            # ── 4. Image ──
            $img = Invoke-ReleaseStep -Ctx $ctx -Key 'image' -Body { param($st) Invoke-ReleaseImageStep -Ctx $ctx -Sha $sha -StepState $st }
            # ── 5. Staging ──
            $stg = Invoke-ReleaseStep -Ctx $ctx -Key 'staging' -Body { param($st) Invoke-ReleaseStagingStep -Ctx $ctx -Sha $sha -Image $img -StepState $st }
            # ── 6. Verify staging ──
            $null = Invoke-ReleaseStep -Ctx $ctx -Key 'verify' -AlwaysRun -Body { param($st) Invoke-ReleaseVerifyStagingStep -Ctx $ctx -Sha $sha -StagingRunId $stg['RunId'] }

            if ($Target -eq 'Production') {
                # ── 7. Production preflight ── (always re-run: the go is per invocation)
                $pp = $null
                $prodState = Get-ReleaseStepState -Ctx $ctx -Key 'prod'
                if ($prodState['status'] -ne 'Completed') {
                    $pp = Invoke-ReleaseStep -Ctx $ctx -Key 'prodpreflight' -AlwaysRun -Body { param($st)
                        if ($prodState['runId'] -or $prodState['dispatchedAt']) {
                            Assert-ReleaseResumeNotFinishedFailed -Ctx $ctx -Sha $sha -StepState $prodState -GoRef $Go   # t/2393: a finished failed run is never re-judged silently
                            Write-ReleaseLog -Ctx $ctx -Event 'resume' -Detail "prod run already dispatched ($($prodState['runId'])); skipping the go and re-attaching"
                            $st['result'] = 're-attaching to the dispatched prod run'
                            return @{ AlreadyServing = $false; Adopt = $prodState['runId'] }
                        }
                        Invoke-ReleaseProdPreflightStep -Ctx $ctx -Sha $sha -VerdictPath $VerdictPath -GoRef $Go -ApprovedBy $ApprovedBy -EnvBaselineTaken:$EnvBaselineTaken -SerializeCanaryPassed:$SerializeCanaryPassed -Force:$Force -IgnoreOrphanRun $IgnoreOrphanRun
                    }
                }
                if ($pp -and $pp['AlreadyServing']) {
                    Write-Information "Production already serves $sha; nothing to dispatch." -Tags 'Milestone'
                }
                else {
                    # ── 8. Production deploy ──
                    $pd = Invoke-ReleaseStep -Ctx $ctx -Key 'prod' -Body { param($st) Invoke-ReleaseProdStep -Ctx $ctx -Sha $sha -PreflightData $pp -StepState $st -DetachAfterTrafficShift:$DetachAfterTrafficShift -GoRef $Go }
                    $ctx.DeployedRevision = $pd['Revision']; $ctx.RollbackTarget = $pd['RollbackTarget']
                    # ── 9. Soak ──
                    if (-not $DetachAfterTrafficShift) {
                        $null = Invoke-ReleaseStep -Ctx $ctx -Key 'soak' -Body { param($st) Invoke-ReleaseSoakStep -Ctx $ctx -RunId $pd['RunId'] -DeployStarted ((ConvertTo-ReleaseUtc $pd['RunCreated'])) -StepState $st }
                    }
                    else {
                        Write-Information ("Detached after the traffic shift. Check the soak later: gh run view {0} -R {1}; and prod-soak-alert issues since {2:u}." -f $pd['RunId'], $ctx.Repo, ((ConvertTo-ReleaseUtc $pd['RunCreated']))) -Tags 'Milestone'
                    }
                    # ── 10. After ──
                    $null = Invoke-ReleaseStep -Ctx $ctx -Key 'after' -Body { param($st) Invoke-ReleaseAfterStep -Ctx $ctx }
                }
            }
            $outcome = 'Succeeded'
        }
    }
    catch [System.Management.Automation.PipelineStoppedException] {
        $outcome = 'Cancelled'
        throw
    }
    catch {
        $stopInfo = Get-ReleaseStopInfo -ErrorRecord $_
        if ($stopInfo) {
            $outcome = $script:ReleaseClassOutcome[$stopInfo.ReleaseClass]
            $retryAfter = $stopInfo.RetryAfter
        }
        else {
            # An error the rules don't cover: fail closed as Unknown, with the raw evidence.
            $outcome = 'Unknown'
            $stopInfo = @{ ReleaseClass = 'Unknown'; Step = $ctx.CurrentStep; Problem = $_.Exception.Message; Location = "$($_.InvocationInfo.ScriptName):$($_.InvocationInfo.ScriptLineNumber)"
                NextSteps = @('This failure has no rule; read the run log', 'Re-run with -Resume once understood'); Evidence = @(($_.ScriptStackTrace -split "`n") | Select-Object -First 5); RowId = ''; RunId = $null; OwningAgent = 'PowerShell'; RetryAfter = $null; Goal = 'Release'
            }
        }
        Write-ReleaseLog -Ctx $ctx -Event 'failed' -Detail "$($stopInfo.ReleaseClass): $($stopInfo.Problem)" -Class $stopInfo.ReleaseClass -RunId $stopInfo.RunId
    }
    finally {
        Clear-ReleaseProgress -Ctx $ctx
        if ($PSCmdlet.ParameterSetName -eq 'Release' -and -not $ctx.WhatIfMode) {
            $ctx.State['outcome'] = $outcome
            Save-ReleaseState -Ctx $ctx
            Exit-ReleaseLock -Ctx $ctx
            $result = New-ReleaseResult -Ctx $ctx -Outcome $outcome -StopInfo $stopInfo -RetryAfter $retryAfter -Started $started
            Write-ReleaseReport -Ctx $ctx -Result $result -StopInfo $stopInfo
        }
        elseif ($PSCmdlet.ParameterSetName -eq 'Refresh' -and $stopInfo) {
            Write-Error -ErrorAction Continue "Deploy-TaxEditorRelease -RefreshDurations failed ($($stopInfo.ReleaseClass)): $($stopInfo.Problem). Run log: $($ctx.LogPath)"
        }
        elseif ($PSCmdlet.ParameterSetName -eq 'Rollback') {
            Exit-ReleaseLock -Ctx $ctx
            $result = New-ReleaseResult -Ctx $ctx -Outcome $outcome -StopInfo $stopInfo -RetryAfter $retryAfter -Started $started
            if ($stopInfo) { Write-ReleaseReport -Ctx $ctx -Result $result -StopInfo $stopInfo }
        }
        $code = if ($script:ReleaseExitCodes.ContainsKey($outcome)) { $script:ReleaseExitCodes[$outcome] } else { 1 }
        $global:LASTEXITCODE = $code
    }
    if ($PassThru -and $result) { $result }
}
