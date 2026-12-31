# t/3836: the nightly new-topic rehearsal. The verdict is checked against real Pester runs, and the alert step of the workflow is
# run as written, in bash, with a stand-in `gh` that records its calls.
# Invoke-Pester ./tests/NewTopicRehearsalWorkflow.Tests.ps1

BeforeAll {
    $script:Root = Split-Path $PSScriptRoot -Parent
    . (Join-Path $script:Root 'operations' 'devops' 'Get-RehearsalVerdict.ps1')
    $script:Yaml = (Get-Content -Raw -LiteralPath (Join-Path $script:Root '.github' 'workflows' 'new-topic-rehearsal.yml')) -replace "`r", ''
    $script:Pwsh = (Get-Process -Id $PID).Path
    $script:Bash = if ($IsWindows) { Join-Path $env:ProgramFiles 'Git' 'bin' 'bash.exe' } else { 'bash' }

    # A real run of a small test file, in its own process so it cannot disturb this one.
    function Get-Why([string]$Tests) {
        $file = Join-Path $TestDrive ('{0}.Tests.ps1' -f [guid]::NewGuid().ToString('n'))
        Set-Content -LiteralPath $file -Value $Tests
        $verdict = Join-Path $script:Root 'operations' 'devops' 'Get-RehearsalVerdict.ps1'
        $pester = (Get-Module Pester).Path   # the same version as this run, never a newer preinstalled one (t/885)
        $run = "Import-Module '$pester'; . '$verdict'; `$c = New-PesterConfiguration; `$c.Run.Path = '$file'; `$c.Run.PassThru = `$true; `$c.Output.Verbosity = 'None'; Get-RehearsalVerdict -Result (Invoke-Pester -Configuration `$c) | ForEach-Object { `"WHY `$_`" }"
        (@(& $script:Pwsh -NoProfile -Command $run 2>$null) -match '^WHY ') -join "`n"
    }

    function Invoke-Alert([string]$Outcome, [string]$Forced = '', [string]$OpenIssue = '') {
        $step = ($script:Yaml -split "- name: Open, update or close the rehearsal issue\n\s+run: \|\n")[1] -replace '(?m)^ {10}', ''
        $calls = Join-Path $TestDrive ('{0}.calls' -f [guid]::NewGuid().ToString('n'))
        $fake = 'gh() { printf "%s\n" "$1 $2 ${*:3}" | tr "\n" " " >> "$CALLS"; echo >> "$CALLS"; if [ "$1 $2" = "issue list" ]; then echo "$OPEN_ISSUE"; fi; }'
        $script = Join-Path $TestDrive 'alert.sh'
        [IO.File]::WriteAllText($script, "$fake`n$step")
        $env:CALLS = $calls -replace '\\', '/'
        $env:OUTCOME = $Outcome; $env:FORCED = $Forced; $env:OPEN_ISSUE = $OpenIssue
        $env:REPO = 'o/r'; $env:RUN_URL = 'https://example.invalid/run'; $env:SHA = 'abcdef0123456789'
        $null = & $script:Bash ($script -replace '\\', '/') 2>&1
        $LASTEXITCODE | Should -Be 0
        if (Test-Path -LiteralPath $calls) { @(Get-Content -LiteralPath $calls) -join "`n" } else { '' }
    }
}

AfterAll {
    foreach ($name in 'CALLS', 'OUTCOME', 'FORCED', 'OPEN_ISSUE', 'REPO', 'RUN_URL', 'SHA') { Remove-Item "Env:$name" -ErrorAction SilentlyContinue }
}

Describe 'the rehearsal verdict (t/3836)' {
    It 'passes a run in which every test ran and passed' {
        Get-Why "Describe 'd' { It 'a' { 1 | Should -Be 1 } }" | Should -BeNullOrEmpty
    }

    It 'fails <Name>' -ForEach @(
        @{ Name = 'a failed test'; Tests = "Describe 'd' { It 'a' { 1 | Should -Be 2 } }"; Why = '1 test\(s\) failed' }
        @{ Name = 'a test file that cannot run'; Tests = "throw 'broken'"; Why = 'test file\(s\) failed' }
        @{ Name = 'a skipped test'; Tests = "Describe 'd' { It 'a' { } ; It 'b' -Skip { } }"; Why = 'skipped' }
        @{ Name = 'a failed setup block'; Tests = "Describe 'd' { BeforeAll { throw 'x' } ; It 'a' { } }"; Why = 'failed' }
        @{ Name = 'a file with no tests'; Tests = "Describe 'd' { }"; Why = 'no tests were found' }
    ) {
        Get-Why $Tests | Should -Match $Why
    }

    It 'fails a missing result' {
        Get-RehearsalVerdict -Result $null | Should -Be 'Pester returned no result'
    }
}

Describe 'the rehearsal step, as written (t/3836)' {
    It 'exits <Code> when the rehearsal <Name>' -ForEach @(
        @{ Name = 'fails'; Tests = "Describe 'd' { It 'a' { 1 | Should -Be 2 } }"; Code = 1 }
        @{ Name = 'passes'; Tests = "Describe 'd' { It 'a' { 1 | Should -Be 1 } }"; Code = 0 }
    ) {
        $lines = ($script:Yaml -split "- name: Run the new-topic rehearsal\n\s+shell: pwsh\n\s+run: \|\n")[1] -split "`n"
        $end = 0; while ($end -lt $lines.Count -and $lines[$end] -match '^( {10}|\s*$)') { $end++ }
        $repo = Join-Path $TestDrive ([guid]::NewGuid().ToString('n'))
        $null = New-Item -ItemType Directory -Force (Join-Path $repo 'operations' 'devops'), (Join-Path $repo 'tests' 'rehearsal')
        Copy-Item (Join-Path $script:Root 'operations' 'devops' 'Get-RehearsalVerdict.ps1') (Join-Path $repo 'operations' 'devops')
        Set-Content -LiteralPath (Join-Path $repo 'tests' 'rehearsal' 'TopicRehearsal.Nightly.ps1') -Value $Tests
        $step = Join-Path $repo 'step.ps1'
        Set-Content -LiteralPath $step -Value (($lines[0..($end - 1)] -replace '^ {10}', '') -join "`n")
        $old = $env:PESTER_VERSION
        $env:PESTER_VERSION = [string](Get-Module Pester).Version
        Push-Location $repo
        try { $null = & $script:Pwsh -NoProfile -File $step 2>&1; $LASTEXITCODE | Should -Be $Code } finally { Pop-Location; $env:PESTER_VERSION = $old }
    }
}

Describe 'the alert step (t/3836)' {
    It 'opens an escalated issue for a rehearsal that ended <_>' -ForEach 'failure', 'cancelled', 'skipped' {
        $calls = Invoke-Alert -Outcome $_
        $calls | Should -Match 'issue create .*--label topic-rehearsal-red --label alert-escalated'
    }

    It 'runs whatever the rehearsal ended as: without always() GitHub skips the job after a failure' {
        $job = ($script:Yaml -split '\n  alert:\n')[1] -split '\n    steps:' | Select-Object -First 1
        $job | Should -Match '(?m)^    needs: rehearsal$'
        $job | Should -Match "(?m)^    if: always\(\) && github\.ref == 'refs/heads/main'$"
    }

    It 'comments on the open issue instead of opening a second one' {
        $calls = Invoke-Alert -Outcome 'failure' -OpenIssue '7'
        $calls | Should -Match 'issue comment 7 '
        $calls | Should -Not -Match 'issue create'
    }

    It 'closes the open issue after a green run, and does nothing when none is open' {
        Invoke-Alert -Outcome 'success' -OpenIssue '7' | Should -Match 'issue close 7 '
        Invoke-Alert -Outcome 'success' | Should -Not -Match 'issue (create|comment|close)'
    }

    It 'files a forced failure under the test label, so no real failure lands on it' {
        $calls = Invoke-Alert -Outcome 'failure' -Forced 'true'
        $calls | Should -Match 'issue list .*--label topic-rehearsal-test'
        $calls | Should -Match 'issue create .*TEST.*--label topic-rehearsal-test --label alert-escalated'
        $calls | Should -Not -Match 'topic-rehearsal-red'
    }

    It 'can only turn a run red with the forced step: it comes after the rehearsal and runs on success only' {
        $forced = ($script:Yaml -split '- name: Forced failure \(test of the alert\)')[1] -split '\n  alert:' | Select-Object -First 1
        $forced | Should -Match '(?m)^\s+if: inputs\.force_failure$'
        $forced | Should -Not -Match 'always\(\)|failure\(\)|continue-on-error'
        $script:Yaml | Should -Not -Match 'continue-on-error'
        $script:Yaml.IndexOf('- name: Run the new-topic rehearsal') | Should -BeLessThan $script:Yaml.IndexOf('- name: Forced failure')
    }
}
