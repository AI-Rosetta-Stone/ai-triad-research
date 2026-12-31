# t/1383: the scheduled-task scripts live in operations/devops/scheduled/. The drift script ran git hourly against a path that was a
# plain directory (no .git) and detached the SHARED checkout; both arms are tested here on a TEMP repo, never the real checkout.
# Run: Invoke-Pester -Path tests/ScheduledTaskScripts.Tests.ps1   (needs git and node on PATH)

BeforeAll {
    . (Join-Path $PSScriptRoot 'LocalAppDataIsolation.Helpers.ps1')
    Enter-IsolatedLocalAppData   # t/2956: wrapper start markers must not reach the real logs
    $script:Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
    $script:Dir = Join-Path $script:Root 'operations/devops/scheduled'
    function script:Invoke-Git { param([string]$C, [string[]]$A) $o = & git -C $C -c user.email=t@e.invalid -c user.name=t -c core.autocrlf=false @A 2>&1; if ($LASTEXITCODE -ne 0) { throw "git $($A -join ' ') failed: $o" }; $o }
    function script:New-TempRepo {
        $base = Join-Path ([IO.Path]::GetTempPath()) ('t1383-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        $origin = Join-Path $base 'origin.git'; $repo = Join-Path $base 'repo'
        New-Item -ItemType Directory -Path $base | Out-Null
        & git init -q --bare -b main $origin
        & git init -q -b main $repo
        $dir = Join-Path $repo 'operations/devops'
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
        # A stub of the drift check the real script runs from the worktree: a fixed "ok" verdict that is not a new state.
        Set-Content -LiteralPath (Join-Path $dir 'check-shared-checkout-drift.mjs') -Value 'console.log(JSON.stringify({ verdict: "ok", isNewState: false, behind: 0, ahead: 0, reasons: [] }));'
        # t/3531: a stub of the alert script the wrapper runs next; it says what it was given, and fails when the drift log's folder holds alerts.fail.
        Set-Content -LiteralPath (Join-Path $dir 'shared-folder-alerts.ps1') -Value 'param($Repo, $DriftJson, [switch]$Live) "got live=$Live verdict=$((Get-Content -Raw $DriftJson | ConvertFrom-Json).verdict)"; if (Test-Path (Join-Path (Split-Path $DriftJson) ''alerts.fail'')) { exit 1 }'
        Invoke-Git $repo @('add', '-A'); Invoke-Git $repo @('commit', '-q', '-m', 'base')
        Invoke-Git $repo @('remote', 'add', 'origin', $origin); Invoke-Git $repo @('push', '-q', 'origin', 'main'); Invoke-Git $repo @('fetch', '-q', 'origin')
        [pscustomobject]@{ Base = $base; Repo = $repo; Log = (Join-Path $base 'drift.log') }
    }
    function script:Invoke-Drift {
        param($T, [string]$Name)
        $out = & pwsh -NoProfile -NonInteractive -File (Join-Path $script:Dir 'shared-checkout-drift.ps1') -Repo $T.Repo -WorktreeName $Name -LogPath $T.Log 2>&1 | Out-String
        [pscustomobject]@{ Exit = $LASTEXITCODE; Out = $out; Log = $(if (Test-Path $T.Log) { Get-Content -Raw $T.Log } else { '' }) }
    }
    $script:Reflog = { param($T) @(Get-Content -LiteralPath (Join-Path $T.Repo '.git/logs/HEAD') -ErrorAction SilentlyContinue).Count }
}

AfterAll { Exit-IsolatedLocalAppData }

Describe 'shared-checkout-drift.ps1 (t/1383)' {
    BeforeEach { $script:T = New-TempRepo }
    AfterEach { Remove-Item -LiteralPath $script:T.Base -Recurse -Force -ErrorAction SilentlyContinue }

    It 't/2320: the default worktree is its own (drift-check), never the one pr-budget-report.ps1 uses, so the two share no index.lock' {
        $dir = Join-Path $PSScriptRoot '../operations/devops/scheduled'
        $drift = Get-Content -LiteralPath (Join-Path $dir 'shared-checkout-drift.ps1') -Raw
        $budget = Get-Content -LiteralPath (Join-Path $dir 'pr-budget-report.ps1') -Raw
        $drift | Should -Match "\[string\]\`$WorktreeName = 'drift-check'"
        $budget | Should -Match "-Name 'budget-report'"   # t/2386: its worktree is tools\budget-report under the lean clone, still its own name
        $drift | Should -Not -Match "\`$WorktreeName = 'budget-report'"
    }

    It 'runs in a real worktree: it creates and re-detaches the worktree, logs a verdict, exits 0' {
        $before = & $script:Reflog $script:T
        $r = Invoke-Drift $script:T 'budget-report'
        $r.Exit | Should -Be 0 -Because $r.Out
        $r.Log | Should -Match 'verdict=ok'
        # second run: the worktree now EXISTS, so the top-level guard runs on a real worktree and must accept it (no false refusal from path spelling)
        $r2 = Invoke-Drift $script:T 'budget-report'
        $r2.Exit | Should -Be 0 -Because $r2.Out
        ([regex]::Matches($r2.Log, 'verdict=ok new=')).Count | Should -Be 2
        $r2.Log | Should -Match 'alerts: got live=True verdict=ok' -Because 't/3531: the alert script runs from the worktree, live, with the drift reading'
        $stamp = Join-Path $script:T.Base 'shared-checkout-drift-last-success.json'
        (Get-Content -Raw $stamp | ConvertFrom-Json).at | Should -Not -BeNullOrEmpty -Because 't/3537: the watchdog reads it'
        Remove-Item -LiteralPath $stamp
        Set-Content -LiteralPath (Join-Path $script:T.Base 'alerts.fail') -Value 'x'
        $r3 = Invoke-Drift $script:T 'budget-report'
        $r3.Exit | Should -Be 1 -Because $r3.Out
        $r3.Log | Should -Match 'ERROR: shared-folder-alerts.ps1 failed \(exit 1\)'
        Test-Path -LiteralPath $stamp | Should -BeFalse -Because 'a failed run renews nothing'
        Test-Path (Join-Path $script:T.Repo '.worktrees/budget-report/.git') | Should -BeTrue
        # the shared repo's own HEAD was never moved: a worktree add and the worktree's checkout do not touch the main reflog
        & $script:Reflog $script:T | Should -Be $before
        (Invoke-Git $script:T.Repo @('rev-parse', '--abbrev-ref', 'HEAD')) | Should -Be 'main'
    }

    It 't/3531: a drift check that prints nothing still reaches the alert script, and the run exits 1' {
        Set-Content -LiteralPath (Join-Path $script:T.Repo 'operations/devops/check-shared-checkout-drift.mjs') -Value ''
        Set-Content -LiteralPath (Join-Path $script:T.Repo 'operations/devops/shared-folder-alerts.ps1') -Value 'param($Repo, $DriftJson, [switch]$Live) "got empty=$([string]::IsNullOrWhiteSpace((Get-Content -Raw $DriftJson)))"'
        Invoke-Git $script:T.Repo @('commit', '-q', '-a', '-m', 'silent check'); Invoke-Git $script:T.Repo @('push', '-q', 'origin', 'main')
        $r = Invoke-Drift $script:T 'budget-report'
        $r.Exit | Should -Be 1 -Because $r.Out
        $r.Log | Should -Match 'alerts: got empty=True'
        $r.Log | Should -Match 'ERROR: no output from the drift check'
    }

    It 'refuses a plain directory under .worktrees/ with no .git: exit 1, "not a worktree", and the shared repo reflog is unchanged' {
        $plain = Join-Path $script:T.Repo '.worktrees/budget-report'
        New-Item -ItemType Directory -Path $plain -Force | Out-Null
        $before = & $script:Reflog $script:T
        $headBefore = Invoke-Git $script:T.Repo @('rev-parse', 'HEAD')
        $r = Invoke-Drift $script:T 'budget-report'
        $r.Exit | Should -Be 1
        $r.Log | Should -Match 'not a worktree'
        & $script:Reflog $script:T | Should -Be $before -Because 'no git command ran against the shared repo'
        (Invoke-Git $script:T.Repo @('rev-parse', 'HEAD')) | Should -Be $headBefore
        (Invoke-Git $script:T.Repo @('rev-parse', '--abbrev-ref', 'HEAD')) | Should -Be 'main' -Because 'the shared checkout was not detached'
    }

    It 'refuses a plain dir with an EMPTY .git folder (it is not a worktree; git would walk up to the shared repo): exit 1, reflog and HEAD unchanged' {
        $plain = Join-Path $script:T.Repo '.worktrees/budget-report'
        New-Item -ItemType Directory -Path (Join-Path $plain '.git') -Force | Out-Null
        $before = & $script:Reflog $script:T
        $headBefore = Invoke-Git $script:T.Repo @('rev-parse', 'HEAD')
        $r = Invoke-Drift $script:T 'budget-report'
        $r.Exit | Should -Be 1
        $r.Log | Should -Match 'not a worktree'
        & $script:Reflog $script:T | Should -Be $before
        (Invoke-Git $script:T.Repo @('rev-parse', 'HEAD')) | Should -Be $headBefore
        (Invoke-Git $script:T.Repo @('rev-parse', '--abbrev-ref', 'HEAD')) | Should -Be 'main'
    }
}

Describe 'the other scheduled scripts carry the same worktree guard (t/1383)' {
    It '<_> refuses a worktree path that has no .git of its own' -ForEach 'stuck-pr-ping', 'worktree-sweep', 'pr-budget-report', 'shared-checkout-drift', 'installation-snapshot', 'pr-doctor' {
        $text = (Get-Content -LiteralPath (Join-Path $script:Dir "$_.ps1") | Where-Object { $_ -notmatch '^\s*#' }) -join "`n"   # code only: a comment may mention git -C $wt
        # t/1772: the guard is a bounded function (Assert-WorktreeIsOwnTopLevel) that asks git for the top level; the call comes before every other use of $wt
        Get-Content -Raw -LiteralPath (Join-Path $script:Dir 'WrapperStages.ps1') | Should -Match "'rev-parse', '--show-toplevel'"   # t/2076: the guard lives in the shared file
        $guard = $text.IndexOf('Assert-WorktreeIsOwnTopLevel $wt')
        $guard | Should -BeGreaterOrEqual 0
        $first = [regex]::Match($text, 'git -C \$wt|Invoke-GitBounded -Dir \$wt|Invoke-GitFetchRetry \$wt|Invoke-WorktreeCheckout \$wt').Index
        $guard | Should -BeLessThan $first -Because 'the guard is the first git call on $wt'
    }
}

Describe 'Install-ScheduledTaskScripts.ps1 (t/1383)' {
    It 'copies every task script and the helpers the wrappers dot-source (every scheduled/*.ps1 but the installer and TaskTriggerOffsets.ps1, plus the one helper from the folder above) to a destination, reports unchanged on the second run, and -WhatIf copies nothing' {
        $d = Join-Path ([IO.Path]::GetTempPath()) ('t1383-inst-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $d | Out-Null
        try {
            $i = Join-Path $script:Dir 'Install-ScheduledTaskScripts.ps1'
            (& pwsh -NoProfile -File $i -Destination $d -WhatIf | Out-String) | Should -Match 'would copy'
            @(Get-ChildItem $d).Count | Should -Be 0
            (& pwsh -NoProfile -File $i -Destination $d | Out-String) | Should -Match 'copied'
            @(Get-ChildItem $d -Filter *.ps1).Count | Should -Be (@(Get-ChildItem $script:Dir -Filter *.ps1 | Where-Object { $_.Name -notin 'Install-ScheduledTaskScripts.ps1', 'TaskTriggerOffsets.ps1' }).Count + 1)   # + CiAlertEscalationVerdict.ps1, from the folder above (t/3313)
            Test-Path (Join-Path $d 'CiAlertEscalationVerdict.ps1') | Should -BeTrue
            (& pwsh -NoProfile -File $i -Destination $d | Out-String) | Should -Not -Match 'copied'
        } finally { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }
    }
}
