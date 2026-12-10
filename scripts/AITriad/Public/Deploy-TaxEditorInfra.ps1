# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Deploy-TaxEditorInfra {
    <#
    .SYNOPSIS
        What-if preview of the Bicep infrastructure at a specific git commit. It no longer applies (t/1784).
    .DESCRIPTION
        Extracts deploy/azure/main.bicep from the commit and runs `az deployment group what-if` on it: a read-only preview. It applies nothing:
        a production infra apply is an ungated path, so a call without -WhatIf is refused with an ActionableError that points to
        Invoke-TaxEditorInfraApply (the go-checked, what-if-verdict-checked route, t/1784). Requires -WhatIf.
    .PARAMETER Commit
        Git commit SHA (full or short) to deploy from.
    .PARAMETER ResourceGroup
        Azure resource group name. Default: ai-triad.
    .PARAMETER Parameters
        Additional Bicep parameters as a hashtable.
    .EXAMPLE
        Deploy-TaxEditorInfra -Commit 'abc1234' -WhatIf
    .EXAMPLE
        Deploy-TaxEditorInfra -Commit 'abc1234' -WhatIf -Parameters @{ containerImage = 'ghcr.io/ai-rosetta-stone/taxonomy-editor:0.8.0' }
    .LINK
        Invoke-TaxEditorInfraApply
    .LINK
        Show-AITriadHelp
    .LINK
        Test-AzureHealth
    .LINK
        Get-ContainerAppRevision
    .LINK
        Remove-StaleContainerImages
    .LINK
        Get-AzureFlightRecorder
    .LINK
        Test-TaxEditorInfra
    .LINK
        Deploy-TaxEditorImage
    #>
    [CmdletBinding(SupportsShouldProcess)]
    param(
        [Parameter(Mandatory, Position = 0)]
        [string]$Commit,

        [Parameter()]
        [string]$ResourceGroup = 'ai-triad',

        [Parameter()]
        [hashtable]$Parameters = @{}
    )

    Set-StrictMode -Version Latest
    $CallerName = 'Deploy-TaxEditorInfra'

    # t/1784: this cmdlet used to run `az deployment group create` after a prompt, an apply path with no go and no verdict. It is a preview now.
    if (-not $WhatIfPreference) {
        throw (New-ActionableError -AsErrorRecord `
            -Goal 'Deploy Bicep infrastructure' `
            -Problem 'Deploy-TaxEditorInfra no longer applies infrastructure: a production apply needs the Tech Lead''s go and a PASS what-if verdict for the sha, which this local az path never checked.' `
            -Location $CallerName `
            -NextSteps @('For a preview run: Deploy-TaxEditorInfra -Commit <sha> -WhatIf',
                         'For an apply run: Invoke-TaxEditorInfraApply -Sha <full sha of origin/main> -Go ''t/N#M'' (the Tech Lead writes ''infra go <sha>'' on that ticket first; DeployAzure supplies the what-if verdict)'))
    }

    # ── Validate az CLI ──────────────────────────────────────────────────
    $AzCmd = Get-Command az -ErrorAction SilentlyContinue
    if (-not $AzCmd) {
        throw (New-ActionableError -AsErrorRecord `
            -Goal 'Deploy Bicep infrastructure' `
            -Problem 'Azure CLI (az) not found on PATH' `
            -Location $CallerName `
            -NextSteps @('Install Azure CLI: https://aka.ms/installazurecli'))
    }

    $AccountJson = & az account show --output json 2>$null
    if ($LASTEXITCODE -ne 0 -or -not $AccountJson) {
        throw (New-ActionableError -AsErrorRecord `
            -Goal 'Deploy Bicep infrastructure' `
            -Problem 'Azure CLI is not logged in' `
            -Location $CallerName `
            -NextSteps @('Run: az login', 'Verify subscription: az account show'))
    }

    # ── Validate git and resolve commit ──────────────────────────────────
    $GitCmd = Get-Command git -ErrorAction SilentlyContinue
    if (-not $GitCmd) {
        throw (New-ActionableError -AsErrorRecord `
            -Goal 'Retrieve Bicep from commit' `
            -Problem 'git not found on PATH' `
            -Location $CallerName `
            -NextSteps @('Install git: https://git-scm.com'))
    }

    $FullSha = & git rev-parse --verify "$Commit" 2>$null
    if ($LASTEXITCODE -ne 0 -or -not $FullSha) {
        throw (New-ActionableError -AsErrorRecord `
            -Goal 'Retrieve Bicep from commit' `
            -Problem "Commit '$Commit' not found in repository" `
            -Location $CallerName `
            -NextSteps @('Verify the commit SHA: git log --oneline',
                         'Fetch from remote if needed: git fetch origin'))
    }
    $ShortSha = $FullSha.Substring(0, [Math]::Min(10, $FullSha.Length))

    # ── Extract Bicep from commit ────────────────────────────────────────
    $BicepContent = & git show "${FullSha}:deploy/azure/main.bicep" 2>$null
    if ($LASTEXITCODE -ne 0 -or -not $BicepContent) {
        throw (New-ActionableError -AsErrorRecord `
            -Goal 'Retrieve Bicep from commit' `
            -Problem "deploy/azure/main.bicep not found at commit $ShortSha" `
            -Location $CallerName `
            -NextSteps @("Verify the file exists at that commit: git show ${ShortSha}:deploy/azure/main.bicep",
                         'The Bicep file may have been added after this commit'))
    }

    $TempFile = [System.IO.Path]::GetTempFileName() -replace '\.tmp$', '.bicep'
    try {
        [System.IO.File]::WriteAllText($TempFile, ($BicepContent -join "`n"))

        # ── Run what-if preview ──────────────────────────────────────────
        Write-Verbose "Running what-if preview for commit $ShortSha..."
        $AzWhatIfArgs = @(
            'deployment', 'group', 'what-if'
            '--resource-group', $ResourceGroup
            '--template-file', $TempFile
            '--no-pretty-print'
        )

        if ($Parameters.Count -gt 0) {
            $ParamArgs = @()
            foreach ($Key in $Parameters.Keys) {
                $ParamArgs += "${Key}=$($Parameters[$Key])"
            }
            $AzWhatIfArgs += '--parameters'
            $AzWhatIfArgs += $ParamArgs
        }

        $WhatIfOutput = & az @AzWhatIfArgs 2>&1 | Out-String

        $HasDeletes = $WhatIfOutput -match '"changeType"\s*:\s*"Delete"'
        if ($HasDeletes) {
            Write-Warning "Bicep what-if detected resource DELETIONS at commit $ShortSha — review carefully."
        }

        # ── Parse change count ───────────────────────────────────────────
        $ChangeCount = 0
        try {
            $JsonOutput = $WhatIfOutput | ConvertFrom-Json -ErrorAction Stop
            if ($JsonOutput.PSObject.Properties['changes']) {
                $ChangeCount = @($JsonOutput.changes).Count
            }
        }
        catch {
            Write-Verbose 'Could not parse what-if JSON output.'
        }

        Write-Verbose "What-if preview: $ChangeCount change(s) detected."

        # ── Preview result (the apply that used to follow is gone, t/1784) ──
        [PSCustomObject]@{
            Action        = 'InfraDeployPreview'
            Commit        = $ShortSha
            ResourceGroup = $ResourceGroup
            HasDeletes    = $HasDeletes
            ChangeCount   = $ChangeCount
            Deployed      = $false
            WhatIfOutput  = $WhatIfOutput.Trim()
            Timestamp     = (Get-Date).ToString('o')
        }
    }
    finally {
        if (Test-Path $TempFile) {
            Remove-Item $TempFile -Force -ErrorAction SilentlyContinue
        }
    }
}
