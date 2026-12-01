# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/964: when the Bicep apply FAILS, the rollback still runs (correctly) but `steps.deploy.outputs.appUrl` is empty,
# so "Verify the restored revision" used to report "app URL unknown" and the Sev-1 step paged although prod was
# serving the revision it had rolled back to. The check now reads the app's ingress FQDN when, and only when,
# the apply output is empty, validates it against the managed environment's default domain, and keeps /health as the verdict.
# These tests EXECUTE the real step script (extracted from the workflow) in a pwsh child, with PowerShell functions
# standing in for `az`, `Test-TaxEditorHealth` and `Start-Sleep`. A failed apply was never reproduced live: the
# stand-ins model what DeployAzure said (t/964#3), not what Azure was observed to do.

BeforeAll {
    $script:RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
    $script:Workflow = Get-Content -Raw (Join-Path $script:RepoRoot '.github' 'workflows' 'deploy-azure.yml')
    $script:CheckName = 'Verify the restored revision after a gate rollback (t/353)'
    function Get-StepText([string]$Name) {
        [regex]::Match($script:Workflow, "(?s)- name: $([regex]::Escape($Name))\r?\n.*?(?=\r?\n      - name:|\r?\n {0,2}\S|\z)").Value
    }
    # The step's `run: |` body, de-indented, with the two ${{ env.* }} expressions the runner would have substituted.
    function Get-StepScript([string]$Text) {
        $m = [regex]::Match($Text, '(?s)\n        run: \|\r?\n(.*)\z')
        $lines = $m.Groups[1].Value -split '\r?\n' | ForEach-Object { if ($_.Length -ge 10) { $_.Substring(10) } else { $_.TrimStart() } }
        ($lines -join "`n").Replace('${{ env.CONTAINER_APP_NAME }}', 'taxonomy-editor').Replace('${{ env.RESOURCE_GROUP }}', 'ai-triad')
    }
    $script:StepScript = Get-StepScript (Get-StepText $script:CheckName)

    # Runs a step script against stand-ins. Returns @{ Output = hashtable of GITHUB_OUTPUT; Calls = string[] }.
    function Invoke-Step([hashtable]$Case, [string]$Script = $script:StepScript) {
        $dir = Join-Path ([IO.Path]::GetTempPath()) ("t964-" + [guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $dir | Out-Null
        $stepFile = Join-Path $dir 'step.ps1'
        # The module import is replaced by the stand-in functions below (the real module would shadow them).
        Set-Content -Path $stepFile -Value ($Script -replace '(?m)^\s*Import-Module \./scripts/AITriad/AITriad\.psm1 -Force\s*$', '')
        $harness = Join-Path $dir 'harness.ps1'
        Set-Content -Path $harness -Value @'
function Start-Sleep { }
function Test-TaxEditorHealth {
    param($BaseUrl, $TimeoutSec, $MaxAttempts, $RetryIntervalSec)
    Add-Content $env:T964_CALLS "health $BaseUrl"
    [pscustomobject]@{ Healthy = ($env:T964_HEALTH -eq 'ok') }
}
function az {
    $a = ($args | ForEach-Object { "$_" }) -join ' '
    Add-Content $env:T964_CALLS "az $a"
    if ($a -match 'revision show') {
        if ($env:T964_REV -eq 'throw') { $global:LASTEXITCODE = 1; return 'not json' }
        $global:LASTEXITCODE = 0; return $env:T964_REVJSON
    }
    if ($a -match 'containerapp env show') { $global:LASTEXITCODE = [int]$env:T964_DOM_RC; return $env:T964_DOM }
    if ($a -match 'containerapp show') { $global:LASTEXITCODE = [int]$env:T964_FQDN_RC; return $env:T964_FQDN }
    $global:LASTEXITCODE = 1
}
. $env:T964_STEP
'@
        $out = Join-Path $dir 'out.txt'; $calls = Join-Path $dir 'calls.txt'
        New-Item -ItemType File -Path $out, $calls | Out-Null
        $defaults = @{
            APP_URL = ''; RESTORED = 'taxonomy-editor--rev1'; CONTAINER_APP_ENV = 'cae-aitriad'
            T964_REV = 'ok'; T964_REVJSON = '{"active":true,"weight":100}'
            T964_FQDN = 'taxonomy-editor.example-1234.eastus.azurecontainerapps.io'; T964_FQDN_RC = '0'
            T964_DOM = 'example-1234.eastus.azurecontainerapps.io'; T964_DOM_RC = '0'
            T964_HEALTH = 'ok'
        }
        $saved = @{}
        $all = $defaults.Clone(); foreach ($k in $Case.Keys) { $all[$k] = $Case[$k] }
        $all['GITHUB_OUTPUT'] = $out; $all['T964_CALLS'] = $calls; $all['T964_STEP'] = $stepFile
        foreach ($k in $all.Keys) { $saved[$k] = [Environment]::GetEnvironmentVariable($k); [Environment]::SetEnvironmentVariable($k, [string]$all[$k]) }
        Push-Location $script:RepoRoot
        try { $null = & pwsh -NoProfile -NonInteractive -File $harness 2>&1 } finally {
            Pop-Location
            foreach ($k in $all.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) }
        }
        $o = @{}
        foreach ($l in (Get-Content $out)) { if ($l -match '^([^=]+)=(.*)$') { $o[$Matches[1]] = $Matches[2] } }
        $c = @(Get-Content $calls)
        Remove-Item -Recurse -Force $dir
        @{ Output = $o; Calls = $c }
    }
}

Describe 'the restored-revision check after a FAILED apply (APP_URL empty) reads the ingress FQDN (t/964)' {
    It 'ARM 1: URL empty, FQDN valid, /health ok -> healthy=true (no Sev-1), and the probe goes to the FQDN host' {
        $r = Invoke-Step @{}
        $r.Output['healthy'] | Should -Be 'true'
        $r.Calls | Should -Contain 'health https://taxonomy-editor.example-1234.eastus.azurecontainerapps.io'
    }

    It 'ARM 2: URL empty, FQDN valid, /health fails -> healthy=false (a true outage still pages)' {
        $r = Invoke-Step @{ T964_HEALTH = 'bad' }
        $r.Output['healthy'] | Should -Be 'false'
        $r.Calls | Where-Object { $_ -like 'health *' } | Should -Not -BeNullOrEmpty
    }

    It 'ARM 3a: URL empty and the FQDN read exits non-zero (even if it printed a valid-looking host) -> healthy=false and NO health probe' {
        $r = Invoke-Step @{ T964_FQDN_RC = '1' }
        $r.Output['healthy'] | Should -Be 'false'
        $r.Calls | Where-Object { $_ -like 'health *' } | Should -BeNullOrEmpty
    }

    It 'ARM 3b: URL empty and the FQDN read returns empty -> healthy=false and NO health probe' {
        $r = Invoke-Step @{ T964_FQDN = '' }
        $r.Output['healthy'] | Should -Be 'false'
        $r.Calls | Where-Object { $_ -like 'health *' } | Should -BeNullOrEmpty
    }

    It 'ARM 3c: URL empty and the default-domain read exits non-zero (even if it printed a value) -> healthy=false and NO health probe (cannot validate)' {
        $r = Invoke-Step @{ T964_DOM_RC = '1' }
        $r.Output['healthy'] | Should -Be 'false'
        $r.Calls | Where-Object { $_ -like 'health *' } | Should -BeNullOrEmpty
    }

    It 'ARM 4: FQDN present but not matching the pattern -> healthy=false and NO health probe' -TestCases @(
        @{ Why = 'a revision host (<app>--rev.<domain>)'; Fqdn = 'taxonomy-editor--rev1.example-1234.eastus.azurecontainerapps.io' }
        @{ Why = 'another app on the same domain'; Fqdn = 'other-app.example-1234.eastus.azurecontainerapps.io' }
        @{ Why = 'the right app on a different domain'; Fqdn = 'taxonomy-editor.evil.example.com' }
        @{ Why = 'an extra label before the domain'; Fqdn = 'taxonomy-editor.extra.example-1234.eastus.azurecontainerapps.io' }
        @{ Why = 'a suffix match only (no dot boundary)'; Fqdn = 'taxonomy-editorexample-1234.eastus.azurecontainerapps.io' }
        @{ Why = 'a semicolon injection'; Fqdn = 'taxonomy-editor.example-1234.eastus.azurecontainerapps.io;x' }
        @{ Why = 'whitespace inside'; Fqdn = 'taxonomy-editor. example-1234.eastus.azurecontainerapps.io' }
        @{ Why = 'a different case'; Fqdn = 'Taxonomy-Editor.example-1234.eastus.azurecontainerapps.io' }
    ) {
        param($Why, $Fqdn)
        $r = Invoke-Step @{ T964_FQDN = $Fqdn }
        $r.Output['healthy'] | Should -Be 'false' -Because $Why
        $r.Calls | Where-Object { $_ -like 'health *' } | Should -BeNullOrEmpty -Because $Why
    }

    It 'ARM 4b: a malformed default domain (not a hostname) never validates, even if the FQDN ends with it' {
        $r = Invoke-Step @{ T964_DOM = 'x y;z'; T964_FQDN = 'taxonomy-editor.x y;z' }
        $r.Output['healthy'] | Should -Be 'false'
        $r.Calls | Where-Object { $_ -like 'health *' } | Should -BeNullOrEmpty
    }

    It 'ARM 5: URL present (the normal path) -> no FQDN read, no default-domain read, the probe gets exactly APP_URL' {
        $r = Invoke-Step @{ APP_URL = 'https://app.example.test' }
        $r.Output['healthy'] | Should -Be 'true'
        $r.Calls | Should -Contain 'health https://app.example.test'
        $r.Calls | Where-Object { $_ -like 'az containerapp show*' -or $_ -like 'az containerapp env show*' } | Should -BeNullOrEmpty
    }

    It 'the revision legs still decide: not active, or weight not 100, still pages even with a valid FQDN and /health ok' -TestCases @(
        @{ Json = '{"active":false,"weight":100}' }
        @{ Json = '{"active":true,"weight":50}' }
    ) {
        param($Json)
        (Invoke-Step @{ T964_REVJSON = $Json }).Output['healthy'] | Should -Be 'false'
    }

    It 'the revision read failing on all three tries still pages (existing behaviour kept)' {
        (Invoke-Step @{ T964_REV = 'throw' }).Output['healthy'] | Should -Be 'false'
    }

    It 'only the FQDN is read from the app (no other template field), with the exact query' {
        $r = Invoke-Step @{}
        $show = $r.Calls | Where-Object { $_ -like 'az containerapp show*' }
        $show | Should -HaveCount 1
        $show | Should -Match '--query properties\.configuration\.ingress\.fqdn -o tsv'
        $show | Should -Match '--name taxonomy-editor -g ai-triad'
        $r.Calls | Where-Object { $_ -like 'az containerapp env show*' } | Should -Match '--query properties\.defaultDomain -o tsv'
    }
}

Describe 'structure pins (t/964)' {
    BeforeAll { $script:Step = Get-StepText $script:CheckName }

    It 'APP_URL stays the first choice, from the Bicep apply output' {
        $script:Step | Should -Match '(?m)^\s+APP_URL: \$\{\{ steps\.deploy\.outputs\.appUrl \}\}\s*$'
    }
    It 'the managed environment name is a step env, not hard-coded in the script, and the default domain is read live' {
        $script:Step | Should -Match '(?m)^\s+CONTAINER_APP_ENV: cae-aitriad\b'
        $script:Step | Should -Match 'az containerapp env show --name \$env:CONTAINER_APP_ENV'
        $script:Step | Should -Not -Match 'azurecontainerapps\.io'
    }
    It 'the step still ends with exit 0 and still hands the verdict to Get-RestoredRevisionVerdict' {
        ($script:Step -split '\r?\n' | Where-Object { $_.Trim() } | Select-Object -Last 1).Trim() | Should -Be 'exit 0'
        $script:Step | Should -Match 'Get-RestoredRevisionVerdict -RestoredRevision'
    }
    It 'the Sev-1 step and the check step conditions are unchanged' {
        $script:Workflow | Should -Match "(?m)^\s+if: always\(\) && steps\.earlier_rollback\.outputs\.fired == 'true' && steps\.restored_check\.outputs\.healthy != 'true'\s*$"
        $script:Workflow | Should -Match "(?m)^\s+if: always\(\) && steps\.earlier_rollback\.outputs\.fired == 'true'\s*$"
    }
}
