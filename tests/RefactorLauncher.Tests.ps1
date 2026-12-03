# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Modules @{ ModuleName = 'Pester'; ModuleVersion = '5.0.0' }

<#
.SYNOPSIS
    Pester tests for operations/devops/refactorer/launch-refactorer.ps1 (t/1081).
.DESCRIPTION
    A stub pi (a .ps1 passed as -PiCommand) records its arguments, PI_CODING_AGENT_DIR and the system-prompt file it was handed. The
    launcher runs as a child process with REFACTOR_PACKET / REFACTOR_WORKTREE set, as drive.ps1 would. No real model, no key.
#>

BeforeAll {
    $script:Launcher = (Resolve-Path (Join-Path $PSScriptRoot '..' 'operations' 'devops' 'refactorer' 'launch-refactorer.ps1')).ProviderPath
    $script:Pwsh = (Get-Process -Id $PID).Path
    $script:Temps = [System.Collections.Generic.List[string]]::new()

    function New-Temp([string]$Prefix) {
        $d = Join-Path ([IO.Path]::GetTempPath()) "$Prefix-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        New-Item -ItemType Directory -Path $d | Out-Null
        $script:Temps.Add($d)
        $d
    }

    $script:Section = "## Local-model mode`nYou run headless on a local model.`n- Edit only the packet's file.`n- Run verify after each edit.`n"
    $script:AgentsText = "# Refactorer`n`n## Mission`nReduce complexity.`n`n$($script:Section)`n## Workflow`nNOT PART OF THE SECTION.`n"

    # The stub pi: records argv (one JSON array), PI_CODING_AGENT_DIR, and a copy of the --append-system-prompt file; exits STUB_PI_EXIT.
    $script:StubDir = New-Temp 'launch-stub'
    $script:StubPi = Join-Path $script:StubDir 'pi-stub.ps1'
    Set-Content -LiteralPath $script:StubPi -Value @'
$log = $env:STUB_PI_LOG
ConvertTo-Json -InputObject @($args) -Compress | Set-Content -LiteralPath "$log.argv"
"$env:PI_CODING_AGENT_DIR" | Set-Content -LiteralPath "$log.agentdir"
$i = [array]::IndexOf(@($args), '--append-system-prompt')
if ($i -ge 0) {
    $f = [string]$args[$i + 1]
    "$f" | Set-Content -LiteralPath "$log.promptpath"
    Copy-Item -LiteralPath $f -Destination "$log.prompttext"
}
exit ([int]($env:STUB_PI_EXIT ?? 0))
'@

    function ConvertTo-FlatText([string]$Text) {
        # PowerShell's error renderer decorates and line-wraps a message (ANSI colour, a ` | ` gutter, a width that differs between a
        # Windows terminal and a Linux runner), so an assertion on a phrase breaks when the wrap falls inside it. Match on flat text.
        $t = $Text -replace "`e\[[0-9;]*m", ''
        $t = $t -replace '(?m)^[ \t]*\|[ \t]?', ''
        ($t -replace '\s+', ' ').Trim()
    }

    function New-Run {
        # A packet file and a worktree folder (not a git repo unless the test makes it one).
        $d = New-Temp 'launch-run'
        $wt = Join-Path $d 'wt'
        New-Item -ItemType Directory -Path $wt | Out-Null
        $packet = Join-Path $d 'p1.json'
        [ordered]@{ id = '9b18718e5d4b'; file = 'taxonomy-editor/src/a.ts'; function = 'big'; targetCc = 10 } | ConvertTo-Json | Set-Content -LiteralPath $packet
        [pscustomobject]@{ Dir = $d; Wt = $wt; Packet = $packet; Log = (Join-Path $d 'pi') }
    }

    function Invoke-Launcher($Run, [hashtable]$Params = @{}, [hashtable]$Env = @{}, [int]$PiExit = 0) {
        $argsList = @('-NoProfile', '-NonInteractive', '-File', $script:Launcher, '-PiCommand', $script:StubPi)
        foreach ($k in $Params.Keys) { $argsList += @("-$k", [string]$Params[$k]) }
        $saved = @{}
        foreach ($n in 'REFACTOR_PACKET', 'REFACTOR_WORKTREE', 'REFACTOR_AGENTS_FILE', 'STUB_PI_LOG', 'STUB_PI_EXIT', 'PI_CODING_AGENT_DIR') { $saved[$n] = [Environment]::GetEnvironmentVariable($n) }
        try {
            $env:REFACTOR_PACKET = $Run.Packet; $env:REFACTOR_WORKTREE = $Run.Wt
            $env:REFACTOR_AGENTS_FILE = $null; $env:PI_CODING_AGENT_DIR = $null
            $env:STUB_PI_LOG = $Run.Log; $env:STUB_PI_EXIT = [string]$PiExit
            foreach ($k in $Env.Keys) { [Environment]::SetEnvironmentVariable($k, [string]$Env[$k]) }
            $out = & $script:Pwsh @argsList 2>&1
            $code = $LASTEXITCODE
        }
        finally { foreach ($n in $saved.Keys) { [Environment]::SetEnvironmentVariable($n, $saved[$n]) } }
        [pscustomobject]@{ Code = $code; Out = (ConvertTo-FlatText (@($out) -join "`n")) }
    }
}

AfterAll {
    foreach ($d in @($script:Temps)) { if ($d) { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue } }
}

Describe 'launch-refactorer.ps1 (t/1081)' -Tag 'devops' {

    It 'runs pi in json mode with the agreed flags, the packet in the prompt, PI_CODING_AGENT_DIR set, exactly the Local-model mode section as the system prompt, and returns pi''s exit code' {
        $run = New-Run
        $agents = Join-Path $run.Dir 'AGENTS.md'
        Set-Content -LiteralPath $agents -Value $script:AgentsText -NoNewline
        $r = Invoke-Launcher $run @{ AgentsFile = $agents; AgentDir = 'X:/pi-agent-dir'; Model = 'prov/some-model:q4' } -PiExit 7
        $r.Code | Should -Be 7 -Because $r.Out
        $argv = @(Get-Content "$($run.Log).argv" -Raw | ConvertFrom-Json)
        $argv[0..2] | Should -Be @('-p', '--no-session', '--mode')
        $argv[3] | Should -Be 'json'
        $argv[4..5] | Should -Be @('--model', 'prov/some-model:q4')
        $argv[6..7] | Should -Be @('--tools', 'read,bash,edit,write')
        $argv[8] | Should -Be '--append-system-prompt'
        $argv.Count | Should -Be 11 -Because 'the last argument is the prompt'
        $argv[10] | Should -Match '9b18718e5d4b'
        $argv[10] | Should -Match 'taxonomy-editor/src/a\.ts'
        $argv[10] | Should -Match ([regex]::Escape($run.Wt))
        $argv[10] | Should -Match 'Stop at PASS\. Do not run git\.'
        (Get-Content "$($run.Log).agentdir" -Raw).Trim() | Should -Be 'X:/pi-agent-dir'
        # The system prompt is the section ONLY: the heading in, the next heading out.
        $text = (Get-Content "$($run.Log).prompttext" -Raw) -replace "`r`n", "`n"
        $text | Should -Be $script:Section
        $text | Should -Not -Match 'NOT PART OF THE SECTION'
        $text | Should -Not -Match 'Reduce complexity'
        # The temp file (and its private directory) is gone afterwards.
        $path = (Get-Content "$($run.Log).promptpath" -Raw).Trim()
        Test-Path -LiteralPath $path | Should -BeFalse
        Test-Path -LiteralPath (Split-Path -Parent $path) | Should -BeFalse
    }

    It 'a missing file, or a file with no Local-model mode section, is an actionable error naming where it looked; pi never runs' {
        $run = New-Run
        $none = Join-Path $run.Dir 'nope.md'
        $r = Invoke-Launcher $run @{ AgentsFile = $none }
        $r.Code | Should -Not -Be 0
        $r.Out | Should -Match 'Goal:\s+Load the Local-model mode instructions'
        $r.Out | Should -Match ([regex]::Escape($none))
        $r.Out | Should -Match 'Resolve:' -Because 'the next steps are listed'
        Test-Path "$($run.Log).argv" | Should -BeFalse -Because 'no fallback text: pi did not run'
        $run2 = New-Run
        $other = Join-Path $run2.Dir 'AGENTS.md'
        Set-Content -LiteralPath $other -Value "# Refactorer`n## Mission`nx`n"
        $r2 = Invoke-Launcher $run2 @{ AgentsFile = $other }
        $r2.Code | Should -Not -Be 0
        $r2.Out | Should -Match "no '## Local-model mode' section"
        Test-Path "$($run2.Log).argv" | Should -BeFalse
    }

    It 'REFACTOR_AGENTS_FILE is honoured when -AgentsFile is not given' {
        $run = New-Run
        $agents = Join-Path $run.Dir 'viaenv.md'
        Set-Content -LiteralPath $agents -Value $script:AgentsText -NoNewline
        $r = Invoke-Launcher $run @{} @{ REFACTOR_AGENTS_FILE = $agents }
        $r.Code | Should -Be 0 -Because $r.Out
        ((Get-Content "$($run.Log).prompttext" -Raw) -replace "`r`n", "`n") | Should -Be $script:Section
    }

    It 'the packet-worktree case: AGENTS.md is absent in the worktree but present (untracked) in the MAIN checkout; it is read from there and never written' {
        $main = New-Temp 'launch-main'
        & git -C $main init -q -b main
        & git -C $main config user.email 't@example.invalid'
        & git -C $main config user.name 't'
        Set-Content -LiteralPath (Join-Path $main 'f.txt') -Value 'x'
        & git -C $main add f.txt
        & git -C $main commit -q -m base
        # refactorer/AGENTS.md exists ONLY in the main checkout, untracked (overlay-only), as in the real repo.
        New-Item -ItemType Directory -Path (Join-Path $main 'refactorer') | Out-Null
        $mainAgents = Join-Path $main 'refactorer' 'AGENTS.md'
        Set-Content -LiteralPath $mainAgents -Value $script:AgentsText -NoNewline
        $before = (Get-FileHash -LiteralPath $mainAgents).Hash
        $wt = Join-Path (New-Temp 'launch-wt') 'refactor-9b18718e5d4b'
        & git -C $main worktree add --detach --quiet $wt HEAD
        Test-Path (Join-Path $wt 'refactorer' 'AGENTS.md') | Should -BeFalse -Because 'the worktree comes from a commit that does not have the overlay file'
        $run = New-Run
        $run.Wt = $wt
        $r = Invoke-Launcher $run
        $r.Code | Should -Be 0 -Because $r.Out
        ((Get-Content "$($run.Log).prompttext" -Raw) -replace "`r`n", "`n") | Should -Be $script:Section
        (Get-FileHash -LiteralPath $mainAgents).Hash | Should -Be $before -Because 'the main checkout is read only'
        (& git -C $main status --porcelain) -join "`n" | Should -Not -Match 'f\.txt'
        & git -C $main worktree remove --force $wt
    }

    It 'without the packet or worktree variables (not run by drive.ps1) it refuses with an actionable error' {
        $run = New-Run
        $env:REFACTOR_PACKET = $null
        $out = & $script:Pwsh -NoProfile -NonInteractive -File $script:Launcher -PiCommand $script:StubPi 2>&1
        $LASTEXITCODE | Should -Not -Be 0
        (ConvertTo-FlatText (@($out) -join "`n")) | Should -Match 'REFACTOR_PACKET is not set'
    }
}
