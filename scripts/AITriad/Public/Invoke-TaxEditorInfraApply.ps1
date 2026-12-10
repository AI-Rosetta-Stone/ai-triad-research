# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Invoke-TaxEditorInfraApply {
    <#
    .SYNOPSIS
        The sanctioned route for a production infra apply: dispatches deploy-infra.yml (apply=true) after the Tech Lead's go and a PASS what-if verdict are read (t/1784).
    .DESCRIPTION
        Security's hook blocks every agent dispatch of deploy-infra.yml with apply=true, so the apply is dispatched here, from inside the module, once these hold:
          1. -Sha is the full 40-hex head of origin/main (the workflow runs at main's head, so a go for another sha would not be what runs);
          2. -Go names the ticket comment (t/N#M) that is the ticket's LAST write, written by the Tech Lead, saying 'infra go <full sha>', at most 24 h old (the
             same go check as the production release, #6499);
          3. deploy-verdicts/whatif-<sha>.json from DeployAzure is a PASS for that sha, 0 unintended, 0 deletes, key vault untouched, and not older than 24 h
             (its content is read, not its name).
        Then it dispatches, finds the run it created and waits for the conclusion. Every stop is an ActionableError; there is no -Force. With -WhatIf nothing needs a go
        or a verdict: it dispatches the workflow with apply=false only (the what-if and the verdict, no apply), which Security's hook allows.
    .PARAMETER Sha
        The full 40-hex commit to apply; must equal origin/main's head.
    .PARAMETER Go
        The ticket comment that records the Tech Lead's go, 't/N#M' (a trailing sha is allowed and must be -Sha). Required for an apply.
    .PARAMETER VerdictDirectory
        Where the what-if verdict files are (default: the AITriad deploy-verdicts folder under the local application data).
    .PARAMETER GoMaxAgeHours
        Lowers the 24 h age limit of the go comment (never raises it).
    .PARAMETER TimeoutMinutes
        How long to wait for the run to finish (default 40).
    .PARAMETER Repo
        owner/name of the repository (default AI-Rosetta-Stone/ai-triad-research).
    .EXAMPLE
        Invoke-TaxEditorInfraApply -Sha 0f861dd37e70889a6699e386aa3387ed221df469 -WhatIf
    .EXAMPLE
        Invoke-TaxEditorInfraApply -Sha 0f861dd37e70889a6699e386aa3387ed221df469 -Go 't/1726#40'
    .LINK
        Deploy-TaxEditorRelease
    .LINK
        Deploy-TaxEditorInfra
    .LINK
        Show-AITriadHelp
    #>
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string]$Sha,
        [string]$Go,
        [string]$VerdictDirectory,
        [ValidateRange(0.01, 24)][double]$GoMaxAgeHours = 24,
        [ValidateRange(1, 120)][double]$TimeoutMinutes = 40,
        [string]$Repo = 'AI-Rosetta-Stone/ai-triad-research'
    )
    Set-StrictMode -Version Latest
    $whatIfOnly = [bool]$WhatIfPreference
    $stateDir = Get-ReleaseStateDirectory
    $ctx = New-ReleaseContext -Repo $Repo -RepoRoot (Get-CodeRoot) -Sha $Sha -Target 'Infra' -Cmdlet $PSCmdlet -WhatIfMode $false -GoMaxAgeHours $GoMaxAgeHours `
        -StateDirectory $stateDir -LogPath (Join-Path $stateDir ("infra-{0:yyyyMMdd-HHmmss}.jsonl" -f (Get-ReleaseUtcNow)))
    $ctx.CurrentStep = 'infra-apply'
    $stop = { param($problem, $next) throw (New-ReleaseStop -Ctx $ctx -Class Precondition -Goal 'Apply production infrastructure' -Problem $problem -Location 'Invoke-TaxEditorInfraApply (t/1784)' -NextSteps $next) }

    # 1. the workflow runs at main's head: -Sha must be it
    $head = Resolve-ReleaseSha -Ctx $ctx -Ref 'main'
    if ($head -ne $Sha) {
        & $stop "-Sha $Sha is not origin/main's head ($head); deploy-infra.yml runs at main's head, so a go for another sha would not be what runs." @('Fetch origin and use the head: git fetch origin; git rev-parse origin/main', 'The Tech Lead''s go and DeployAzure''s verdict must be for that sha')
    }

    if ($whatIfOnly) {
        $r = Invoke-InfraWorkflowRun -Ctx $ctx -Apply 'false' -TimeoutMinutes $TimeoutMinutes
        if ($r.Conclusion -ne 'success') {
            throw (New-ReleaseStop -Ctx $ctx -Class WorkflowBug -Goal 'Run the infra what-if' -Problem "deploy-infra.yml (apply=false) run $($r.RunId) concluded '$($r.Conclusion)' ($($r.Url))." -Location 'Invoke-TaxEditorInfraApply (t/1784)' `
                    -NextSteps @("Read the run and its summary: $($r.Url)"))
        }
        return [pscustomobject]@{ Sha = $Sha; Mode = 'WhatIf'; Applied = $false; RunId = $r.RunId; Url = $r.Url; Conclusion = $r.Conclusion }
    }

    # 2. the go, 3. the verdict (each refuses with an ActionableError; no skip, no override)
    if (-not $Go) { & $stop 'An apply needs -Go (the ticket comment, t/N#M, where the Tech Lead wrote ''infra go <sha>'').' @("Have the Tech Lead write 't/N#M infra go $Sha', then run: Invoke-TaxEditorInfraApply -Sha $Sha -Go 't/N#M'") }
    $commentId = Confirm-InfraGoComment -Ctx $ctx -Sha $Sha -GoRef $Go -MaxAgeHours $GoMaxAgeHours
    if (-not $VerdictDirectory) { $VerdictDirectory = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'AITriad' 'deploy-verdicts' }
    $verdict = Read-InfraWhatIfVerdict -Ctx $ctx -Sha $Sha -Directory $VerdictDirectory
    $goRef = "$commentId infra go $Sha"      # deploy-infra.yml wants t/N#M plus the full sha it runs

    if (-not $PSCmdlet.ShouldProcess("deploy-infra.yml apply=true at $Sha", 'Dispatch the production infra apply')) { Write-ReleaseLog -Ctx $ctx -EventName 'infra-dispatch-declined' -Detail "the apply of sha-$Sha was declined at the prompt; nothing was dispatched"; return }
    $r = Invoke-InfraWorkflowRun -Ctx $ctx -Apply 'true' -GoRef $goRef -TimeoutMinutes $TimeoutMinutes
    if ($r.Conclusion -ne 'success') {
        throw (New-ReleaseStop -Ctx $ctx -Class WorkflowBug -Goal 'Apply production infrastructure' -Problem "deploy-infra.yml run $($r.RunId) concluded '$($r.Conclusion)' ($($r.Url))." -Location 'Invoke-TaxEditorInfraApply (t/1784)' `
                -NextSteps @("Read the run and its summary: $($r.Url)", 'Do not dispatch again before reading it; a failed apply may have changed some resources'))
    }
    [pscustomobject]@{ Sha = $Sha; Mode = 'Apply'; Applied = $true; Go = $commentId; Verdict = $verdict.Path; RunId = $r.RunId; Url = $r.Url; Conclusion = $r.Conclusion }
}
