# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1004 (TL p/9#1068, #1073): deploy-azure.yml's t/4194 older-than-running guard no longer fails open on an inconclusive read.
# Get-DeployAgeVerdict.Tests.ps1 pins the decision logic. This file pins the WORKFLOW's wiring (text) and runs the real step's
# script in a pwsh child with `git` replaced by a PowerShell function, so the glue (inputs -> env -> override -> verdict ->
# exit code and run summary) is exercised end to end without a repo, Azure or a deploy.

BeforeAll {
    $script:Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
    $script:Workflow = (Get-Content -Raw -LiteralPath (Join-Path $script:Root '.github' 'workflows' 'deploy-azure.yml')) -replace "`r`n", "`n"
    $script:Sha = '0123456789abcdef0123456789abcdef01234567'
    $script:Other = 'fedcba9876543210fedcba9876543210fedcba98'

    # The guard step: from its name line to the next step; its run: block, dedented.
    $m = [regex]::Match($script:Workflow, '(?ms)^      - name: Refuse to deploy a commit older than the one running in prod[^\n]*\n(?<step>.*?)(?=^      - name: )')
    $script:Step = $m.Groups['step'].Value
    $lines = $script:Step -split "`n"
    $runAt = [array]::FindIndex($lines, [Predicate[string]]{ param($l) $l -match '^        run: \|\s*$' })
    $body = New-Object System.Collections.Generic.List[string]
    if ($runAt -ge 0) {
        for ($i = $runAt + 1; $i -lt $lines.Count; $i++) {
            if ($lines[$i] -ne '' -and $lines[$i] -notmatch '^          ') { break }
            $body.Add(($lines[$i] -replace '^ {10}', ''))
        }
    }
    $script:RunScript = ($body -join "`n")
    $script:Header = if ($runAt -ge 0) { ($lines[0..($runAt - 1)] -join "`n") } else { '' }

    # Runs the real step script. $GitMode: what the stubbed git does. Returns @{ ExitCode; Output; Summary }.
    function script:Invoke-Guard {
        param(
            [string]$ProdRev = 'taxonomy-editor--deploy-7eb71fb-87472',
            [string]$InputSha = $script:Sha,
            [ValidateSet('unresolvable', 'error128', 'older', 'ancestor')][string]$GitMode = 'ancestor',
            [string]$SkipAgeGuard = 'false',
            [string]$GoRef = ''
        )
        $dir = Join-Path ([System.IO.Path]::GetTempPath()) ("t1004-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $dir | Out-Null
        try {
            $summary = Join-Path $dir 'summary.md'
            $stepFile = Join-Path $dir 'step.ps1'
            $runner = Join-Path $dir 'runner.ps1'
            Set-Content -LiteralPath $stepFile -Value $script:RunScript -Encoding utf8
            Set-Content -LiteralPath $runner -Encoding utf8 -Value @'
param([string]$Step, [string]$Mode)
$ErrorActionPreference = 'Stop'
# `git` as a function shadows the executable; $global:LASTEXITCODE is what the step reads.
function git {
    $a = @($args)
    switch ($a[0]) {
        'rev-parse'  { if ($Mode -eq 'unresolvable') { $global:LASTEXITCODE = 128; return $null } $global:LASTEXITCODE = 0; return '1111111111111111111111111111111111111111' }
        'merge-base' { $global:LASTEXITCODE = switch ($Mode) { 'error128' { 128 } 'older' { 1 } default { 0 } }; return $null }
        default      { $global:LASTEXITCODE = 1; return $null }   # cat-file etc: the containment check cannot verify, so an exit 1 stays a refuse
    }
}
. $Step
exit $LASTEXITCODE
'@
            $env:PROD_REV = $ProdRev; $env:INPUT_SHA = $InputSha; $env:SKIP_AGE_GUARD = $SkipAgeGuard; $env:GO_REF = $GoRef
            $savedSummary = $env:GITHUB_STEP_SUMMARY
            $env:GITHUB_STEP_SUMMARY = $summary; $env:CONTAINER_APP_NAME = 'x'
            Push-Location $script:Root
            try {
                $out = & pwsh -NoProfile -NonInteractive -File $runner -Step $stepFile -Mode $GitMode 2>&1 | ForEach-Object { "$_" }
                $code = $LASTEXITCODE
            } finally { Pop-Location }
            return [pscustomobject]@{ ExitCode = $code; Output = ($out -join "`n"); Summary = $(if (Test-Path -LiteralPath $summary) { Get-Content -Raw -LiteralPath $summary } else { '' }) }
        } finally {
            Remove-Item Env:PROD_REV, Env:INPUT_SHA, Env:SKIP_AGE_GUARD, Env:GO_REF, Env:CONTAINER_APP_NAME -ErrorAction SilentlyContinue
            # t/2936: Pester shares one process, so give the runner its step-summary variable back (a $null assignment deletes it, which restores "was absent").
            $env:GITHUB_STEP_SUMMARY = $savedSummary
            Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

Describe 'deploy-azure.yml: the inputs (t/1004)' {
    It 'defines skip_age_guard as a choice defaulting to false, and go_ref as a string defaulting to empty' {
        $script:Workflow | Should -Match "(?s)\n      skip_age_guard:\n(?:        [^\n]*\n)*?        default: 'false'\n        type: choice\n        options:\n          - 'false'\n          - 'true'"
        $script:Workflow | Should -Match "(?s)\n      go_ref:\n(?:        [^\n]*\n)*?        default: ''\n        type: string"
    }
    It 'go_ref is defined once (t/949 reuses this definition, not a second one)' {
        ([regex]::Matches($script:Workflow, '(?m)^      go_ref:')).Count | Should -Be 1
        ([regex]::Matches($script:Workflow, '(?m)^      skip_age_guard:')).Count | Should -Be 1
    }
}

Describe 'deploy-azure.yml: the guard step wiring (t/1004)' {
    It 'found the step and its run script (the scan did not break)' {
        $script:Step | Should -Not -BeNullOrEmpty
        $script:RunScript | Should -Match 'Get-DeployAgeVerdict'
    }
    It 'passes both inputs through the environment only, never ${{ }} inside the script' {
        $script:Header | Should -Match 'SKIP_AGE_GUARD: \$\{\{ inputs\.skip_age_guard \}\}'
        $script:Header | Should -Match 'GO_REF: \$\{\{ inputs\.go_ref \}\}'
        $script:RunScript | Should -Not -Match '\$\{\{'
    }
    It 'decides the override with Test-DeployAgeOverride and hands only its Valid flag to the verdict' {
        $script:RunScript | Should -Match 'Test-DeployAgeOverride -SkipAgeGuard \$env:SKIP_AGE_GUARD -GoRef \$env:GO_REF -RequestedSha \$Requested'
        $script:RunScript | Should -Match 'Get-DeployAgeVerdict [^\n]*-OverrideAccepted \$Override\.Valid'
    }
    It 'an inconclusive refuse says it was inconclusive, to re-run, and exits 1' {
        $script:RunScript | Should -Match "(?s)if \(\`$Verdict\.Inconclusive\) \{.*?INCONCLUSIVE.*?re-run the deploy.*?skip_age_guard=true.*?exit 1"
    }
    It 'ends by clearing $LASTEXITCODE, because the pwsh step wrapper exits with it (a stale 128 would fail a step that chose to proceed)' {
        $script:RunScript.TrimEnd() | Should -Match '\$global:LASTEXITCODE = 0$'
    }
    It 'no fail-open text is left: the warn-proceed branch is the recorded override and writes the run summary' {
        $script:RunScript | Should -Not -Match 'fail-open'
        $script:RunScript | Should -Match "(?s)'warn-proceed' \{.*?recorded override.*?GITHUB_STEP_SUMMARY"
    }
}

Describe 'deploy-azure.yml: the real guard step, run end to end with a stubbed git (t/1004)' {
    It 'an inconclusive read (<Mode>) REFUSES with no override: exit 1 and the re-run text' -ForEach @(
        @{ Mode = 'unresolvable'; Rev = 'taxonomy-editor--deploy-7eb71fb-87472'; Want = 'unresolvable-sha' }
        @{ Mode = 'error128';     Rev = 'taxonomy-editor--deploy-7eb71fb-87472'; Want = 'git-error-exit-128' }
        @{ Mode = 'ancestor';     Rev = 'some-hand-created-revision';            Want = 'unparseable-revision-name' }
    ) {
        $r = Invoke-Guard -ProdRev $Rev -GitMode $Mode
        $r.ExitCode | Should -Be 1 -Because $r.Output
        $r.Output | Should -Match 'INCONCLUSIVE'
        $r.Output | Should -Match ([regex]::Escape($Want))
        $r.Output | Should -Match 're-run the deploy'
        $r.Summary | Should -BeNullOrEmpty
    }
    It 'the same inconclusive read (<Mode>) PROCEEDS with a recorded override: exit 0, a warning and a summary block naming reason, sha and go_ref' -ForEach @(
        @{ Mode = 'unresolvable'; Rev = 'taxonomy-editor--deploy-7eb71fb-87472'; Want = 'unresolvable-sha' }
        @{ Mode = 'error128';     Rev = 'taxonomy-editor--deploy-7eb71fb-87472'; Want = 'git-error-exit-128' }
        @{ Mode = 'ancestor';     Rev = 'some-hand-created-revision';            Want = 'unparseable-revision-name' }
    ) {
        $go = "t/1004#3 $script:Sha"
        $r = Invoke-Guard -ProdRev $Rev -GitMode $Mode -SkipAgeGuard 'true' -GoRef $go
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $r.Output | Should -Match '::warning::t/4194 guard'
        $r.Output | Should -Match 'recorded override'
        $r.Summary | Should -Match ([regex]::Escape($Want))
        $r.Summary | Should -Match ([regex]::Escape($script:Sha))
        $r.Summary | Should -Match ([regex]::Escape($go))
    }
    It 'a requested override with a BAD go_ref still refuses and says why it was not honoured (<Why>)' -ForEach @(
        @{ Why = 'empty go_ref';           Go = '' }
        @{ Why = 'no ticket reference';    Go = '0123456789abcdef0123456789abcdef01234567' }
        @{ Why = "another commit's sha";   Go = 't/1004#3 fedcba9876543210fedcba9876543210fedcba98' }
        @{ Why = 'a short sha';            Go = 't/1004#3 0123456789ab' }
    ) {
        $r = Invoke-Guard -GitMode 'error128' -SkipAgeGuard 'true' -GoRef $Go
        $r.ExitCode | Should -Be 1 -Because $r.Output
        $r.Output | Should -Match 'skip_age_guard=true was set but NOT honoured'
        $r.Summary | Should -BeNullOrEmpty
    }
    It 'a go_ref alone, without skip_age_guard=true, overrides nothing' {
        $r = Invoke-Guard -GitMode 'error128' -SkipAgeGuard 'false' -GoRef "t/1004#3 $script:Sha"
        $r.ExitCode | Should -Be 1 -Because $r.Output
    }
    It 'an override whose requested sha is not a full 40-hex sha is refused (fail closed)' {
        $r = Invoke-Guard -GitMode 'error128' -InputSha 'abc1234' -SkipAgeGuard 'true' -GoRef 't/1004#3 abc1234'
        $r.ExitCode | Should -Be 1 -Because $r.Output
    }
    It 'a DEFINITE older commit (merge-base exit 1) still refuses WITH a valid override: the override never relaxes it' {
        $r = Invoke-Guard -GitMode 'older' -SkipAgeGuard 'true' -GoRef "t/1004#3 $script:Sha"
        $r.ExitCode | Should -Be 1 -Because $r.Output
        $r.Output | Should -Match 'NOT a descendant'
        $r.Output | Should -Not -Match 'INCONCLUSIVE'
        $r.Summary | Should -BeNullOrEmpty
    }
    It 'a normal forward deploy (is-ancestor) proceeds with and without the override inputs' {
        (Invoke-Guard -GitMode 'ancestor').ExitCode | Should -Be 0
        (Invoke-Guard -GitMode 'ancestor' -SkipAgeGuard 'true' -GoRef "t/1004#3 $script:Sha").ExitCode | Should -Be 0
    }
    It 'a genuine first deploy (no active prod revision) proceeds with no override' {
        $r = Invoke-Guard -ProdRev '' -GitMode 'ancestor'
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $r.Output | Should -Match 'no-active-prod-revision'
    }
}
