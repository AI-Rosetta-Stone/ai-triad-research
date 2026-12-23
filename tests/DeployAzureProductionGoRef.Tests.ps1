# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/949 (TL t/949#6): deploy-azure.yml's preflight refuses a PRODUCTION dispatch whose go_ref is empty or does not follow the one go rule
# (starts with t/N#M and contains the full 40-hex sha), and writes go_ref to the run summary on every production run. This file pins the
# step's wiring (text) and runs the REAL step script in a pwsh child (inputs -> env -> Test-DeployGoRef -> exit code and run summary),
# like DeployAzureAgeGuardOverride.Tests.ps1 does for the older-than-running guard. Pester 5.7.1.

BeforeAll {
    $script:Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
    $script:Workflow = (Get-Content -Raw -LiteralPath (Join-Path $script:Root '.github' 'workflows' 'deploy-azure.yml')) -replace "`r`n", "`n"
    $script:Sha = '0123456789abcdef0123456789abcdef01234567'
    $script:Other = 'fedcba9876543210fedcba9876543210fedcba98'

    $m = [regex]::Match($script:Workflow, '(?ms)^      - name: Require a recorded go for a production dispatch \(t/949\)\n(?<step>.*?)(?=^      - (?:name|uses): )')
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

    # Runs the real step script in a child with the step's env. Returns @{ ExitCode; Output; Summary }.
    function script:Invoke-GoStep {
        param([AllowEmptyString()][string]$GoRef = '', [string]$InputSha = $script:Sha)
        $dir = Join-Path ([System.IO.Path]::GetTempPath()) ("t949-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $dir | Out-Null
        try {
            $summary = Join-Path $dir 'summary.md'
            $stepFile = Join-Path $dir 'step.ps1'
            Set-Content -LiteralPath $stepFile -Value $script:RunScript -Encoding utf8
            $savedSummary = $env:GITHUB_STEP_SUMMARY
            $env:GO_REF = $GoRef; $env:DEPLOY_SHA = $InputSha; $env:GITHUB_STEP_SUMMARY = $summary
            Push-Location $script:Root   # the step dot-sources ./operations/devops/Get-DeployAgeVerdict.ps1 from the workspace root
            try {
                $out = & pwsh -NoProfile -NonInteractive -File $stepFile 2>&1 | ForEach-Object { "$_" }
                $code = $LASTEXITCODE
            } finally { Pop-Location }
            [pscustomobject]@{ ExitCode = $code; Output = ($out -join "`n"); Summary = $(if (Test-Path -LiteralPath $summary) { Get-Content -Raw -LiteralPath $summary } else { '' }) }
        } finally {
            Remove-Item Env:GO_REF, Env:DEPLOY_SHA -ErrorAction SilentlyContinue
            # t/2936: Pester shares one process, so give the runner its step-summary variable back (a $null assignment deletes it, which restores "was absent").
            $env:GITHUB_STEP_SUMMARY = $savedSummary
            Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

Describe 'deploy-azure.yml: the production go step (t/949), wiring' {
    It 'exists in preflight, runs only for environment=production, before the digest resolution, and reads its inputs from env' {
        $script:Step | Should -Not -BeNullOrEmpty
        $script:Header | Should -Match "if: inputs\.environment != 'staging'" -Because 'fail closed: every environment except an explicit staging is checked'
        $script:Header | Should -Match 'GO_REF: \$\{\{ inputs\.go_ref \}\}'
        $script:Header | Should -Match 'DEPLOY_SHA: \$\{\{ inputs\.sha \}\}'
        $script:RunScript | Should -Not -Match '\$\{\{' -Because 'no expression is interpolated into the script text (M14)'
        $pre = $script:Workflow.Substring($script:Workflow.IndexOf("`n  preflight:`n"), $script:Workflow.IndexOf("`n  pin-digest:`n") - $script:Workflow.IndexOf("`n  preflight:`n"))
        $pre.IndexOf('Require a recorded go for a production dispatch (t/949)') | Should -BeGreaterThan 0
        $pre.IndexOf('Require a recorded go for a production dispatch (t/949)') | Should -BeLessThan $pre.IndexOf('Resolve image digest from per-SHA tag')
    }
    It 'uses the ONE rule: Test-DeployGoRef from Get-DeployAgeVerdict.ps1, and no second go_ref pattern in the step' {
        $script:RunScript | Should -Match 'Get-DeployAgeVerdict\.ps1'
        $script:RunScript | Should -Match 'Test-DeployGoRef -GoRef \$env:GO_REF -RequestedSha \$env:DEPLOY_SHA'
        $script:RunScript | Should -Not -Match 't/\[0-9\]\+#' -Because 'the t/N#M regex lives only in Test-DeployGoRef'
        (Get-Content -Raw -LiteralPath (Join-Path $script:Root 'operations' 'devops' 'Get-DeployAgeVerdict.ps1')) | Should -Match 'function Test-DeployGoRef'
    }
    It 'writes go_ref to the summary BEFORE it can refuse, sanitized like the guard override summary' {
        $script:RunScript | Should -Match "-replace '\[\\r\\n``\]', ''"
        $script:RunScript.IndexOf('GITHUB_STEP_SUMMARY') | Should -BeLessThan $script:RunScript.IndexOf('exit 1')
    }
    It 'fail closed (SO p/233#634): staging is still rejected by the staging-reject step with its own message, which runs BEFORE the go step; an unknown environment reaches the go step and is refused there' {
        $rej = [regex]::Match($script:Workflow, "(?ms)^      - name: Reject staging dispatches\n        if: inputs\.environment == 'staging'\n(?<b>.*?)(?=^      - (?:name|uses): )")
        $rej.Success | Should -BeTrue
        $rej.Groups['b'].Value | Should -Match 'This workflow is production-only'
        $script:Workflow.IndexOf('Reject staging dispatches') | Should -BeLessThan $script:Workflow.IndexOf('Require a recorded go for a production dispatch (t/949)')
        # The only declared environment option is production, so staging and any unknown value can only come from a future edit.
        $script:Workflow | Should -Match "(?s)\n      environment:\n.*?options:\n          - production\n      sha:"
        # The go step's condition is the negation of the reject step's: staging -> only the reject step runs; production or an unknown value -> the go step runs.
        $script:Header | Should -Match "if: inputs\.environment != 'staging'"
        # An unknown environment with no go_ref (the step never reads the environment) is refused by the go step's script.
        $r = Invoke-GoStep -GoRef ''
        $r.ExitCode | Should -Be 1
        $r.Output | Should -Match 't/949: a production dispatch needs a recorded go'
    }
    It 'go_ref is documented as required for production in the input description' {
        $script:Workflow | Should -Match "(?s)\n      go_ref:\n        description: '[^\n]*REQUIRED for every production dispatch \(t/949\)"
    }
}

Describe 'deploy-azure.yml: the production go step (t/949), both arms, the real script' {
    It 'valid go_ref: passes, and the summary shows go_ref, sha and the accepted verdict' {
        $go = "t/949#6 go sha $($script:Sha)"
        $r = Invoke-GoStep -GoRef $go
        $r.ExitCode | Should -Be 0 -Because $r.Output
        $r.Summary | Should -Match '### Production go \(t/949\)'
        $r.Summary | Should -Match ([regex]::Escape("- go_ref: ``$go``"))
        $r.Summary | Should -Match ([regex]::Escape("- sha: ``$($script:Sha)``"))
        $r.Summary | Should -Match '- verdict: accepted'
        $r.Output | Should -Match 'production go recorded in the run summary'
    }
    It 'refuses (exit 1, ::error::, and the summary still records what was sent) for: empty, no t/N#M prefix, wrong sha, abbreviated sha, abbreviated dispatched sha' {
        $cases = @(
            @{ Name = 'empty'; Go = ''; Sha = $script:Sha; Why = 't/N#M' },
            @{ Name = 'no t/N#M prefix'; Go = "go sha $($script:Sha)"; Sha = $script:Sha; Why = 't/N#M' },
            @{ Name = 'ping-style prefix'; Go = "ping p/9#1 go sha $($script:Sha)"; Sha = $script:Sha; Why = 't/N#M' },
            @{ Name = 'wrong sha'; Go = "t/949#6 go sha $($script:Other)"; Sha = $script:Sha; Why = 'full sha being deployed' },
            @{ Name = 'abbreviated sha in go_ref'; Go = "t/949#6 go sha $($script:Sha.Substring(0, 12))"; Sha = $script:Sha; Why = 'full sha being deployed' },
            @{ Name = 'EMPTY sha input (fails closed: no sha, so no go can name it)'; Go = "t/949#6 go sha $($script:Sha)"; Sha = ''; Why = 'full 40-hex sha' },
            @{ Name = 'abbreviated dispatched sha'; Go = "t/949#6 go sha $($script:Sha.Substring(0, 12))"; Sha = $script:Sha.Substring(0, 12); Why = 'full 40-hex sha' })
        foreach ($c in $cases) {
            $r = Invoke-GoStep -GoRef $c.Go -InputSha $c.Sha
            $r.ExitCode | Should -Be 1 -Because $c.Name
            $r.Output | Should -Match '::error::t/949: a production dispatch needs a recorded go' -Because $c.Name
            $r.Output | Should -Match ([regex]::Escape($c.Why)) -Because $c.Name
            $r.Summary | Should -Match '- verdict: REFUSED' -Because "the summary is written on every production run: $($c.Name)"
            $r.Summary | Should -Match '### Production go \(t/949\)' -Because $c.Name
        }
    }
    It 'an empty or abbreviated sha input fails closed even with a well-formed go_ref (the step never reads a sha it cannot trust), and an empty go_ref with an empty sha too' {
        (Invoke-GoStep -GoRef "t/949#6 go sha $($script:Sha)" -InputSha '').ExitCode | Should -Be 1
        (Invoke-GoStep -GoRef '' -InputSha '').ExitCode | Should -Be 1
        (Invoke-GoStep -GoRef '' -InputSha '').Summary | Should -Match '- sha: ``'
    }
    It 'a go_ref with newlines or backticks cannot forge summary lines or workflow commands' {
        $evil = "t/949#6 go sha $($script:Sha)`n::error::forged`n- verdict: accepted``x"
        $r = Invoke-GoStep -GoRef $evil
        ($r.Summary -split "`n" | Where-Object { $_ -match '^- verdict:' }).Count | Should -Be 1
        $r.Summary | Should -Not -Match '(?m)^::error::forged'
    }
}
