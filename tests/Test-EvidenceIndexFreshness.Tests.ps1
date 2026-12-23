# Tag: unit (t/3003)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The stale-evidence-index alarm (operations/devops/Test-EvidenceIndexFreshness.ps1): equal, different, within the allowed gap, failed build.
.DESCRIPTION
    The state cases run the real builder over small git repositories made in TestDrive; nothing outside them is read, and gh is mocked.
#>

BeforeAll {
    $script:Code = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
    . (Join-Path $script:Code 'operations' 'devops' 'Test-EvidenceIndexFreshness.ps1')
    $script:Utf8 = [System.Text.UTF8Encoding]::new($false)

    function script:Write-Text([string]$Path, [string]$Text) {
        [void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $Path))
        [System.IO.File]::WriteAllText($Path, $Text, $script:Utf8)
    }
    function script:Save-Repo([string]$Repo, [datetimeoffset]$When) {
        $env:GIT_COMMITTER_DATE = $When.ToString('o'); $env:GIT_AUTHOR_DATE = $env:GIT_COMMITTER_DATE
        try {
            git -C $Repo add -A 2>&1 | Out-Null
            git -C $Repo -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false -c core.hooksPath=/dev/null commit -q -m x 2>&1 | Out-Null
            if ($LASTEXITCODE -ne 0) { throw "commit failed in $Repo" }
        }
        finally { Remove-Item Env:GIT_COMMITTER_DATE, Env:GIT_AUTHOR_DATE }
    }
    function script:New-Repo([string]$Name) {
        $r = Join-Path $TestDrive "$Name-$([guid]::NewGuid().ToString('N').Substring(0,6))"
        [void][System.IO.Directory]::CreateDirectory($r)
        git -C $r init -q 2>&1 | Out-Null
        git -C $r config core.autocrlf false
        $r
    }
    # A data and a sources repo whose committed index is a real build of them, both committed -Age ago.
    function script:New-World([timespan]$Age) {
        $data = script:New-Repo 'data'; $src = script:New-Repo 'src'
        script:Write-Text (Join-Path $data 'summaries' 'doc-a.json') '{"doc_id":"doc-a","pov_summaries":{"accelerationist":{"key_points":[{"taxonomy_node_id":"acc-beliefs-001","point":"A point.","verbatim":"A point.","stance":"aligned"}]}},"factual_claims":[]}'
        script:Write-Text (Join-Path $data 'taxonomy' 'Origin' 'source_evidence_index.json') "{}`n"
        script:Write-Text (Join-Path $src 'doc-a' 'metadata.json') '{"id":"doc-a"}'
        $built = Join-Path $TestDrive "built-$([guid]::NewGuid().ToString('N').Substring(0,6)).json"
        $python = if (Get-Command python -ErrorAction SilentlyContinue) { 'python' } else { 'python3' }
        & $python -I (Join-Path $script:Code 'scripts' 'build-evidence-index.py') --out $built --data-root $data --sources-root $src 2>&1 | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'fixture build failed' }
        Copy-Item -LiteralPath $built -Destination (Join-Path $data 'taxonomy' 'Origin' 'source_evidence_index.json') -Force
        $when = [datetimeoffset]::UtcNow - $Age
        script:Save-Repo $src $when.AddMinutes(-1)
        script:Save-Repo $data $when
        @{ Data = $data; Sources = $src }
    }
    function script:Add-Summary($World, [timespan]$Age) {
        script:Write-Text (Join-Path $World.Data 'summaries' 'doc-b.json') '{"doc_id":"doc-b","pov_summaries":{"safetyist":{"key_points":[{"taxonomy_node_id":"saf-beliefs-001","point":"Another.","verbatim":"Another.","stance":"aligned"}]}},"factual_claims":[]}'
        script:Save-Repo $World.Data ([datetimeoffset]::UtcNow - $Age)
    }
    function script:Get-Result($World, [string]$CodeRoot = $script:Code) {
        $s = Get-EvidenceIndexState -DataRepo $World.Data -SourcesRepo $World.Sources -CodeRoot $CodeRoot
        @{ State = $s; Result = Get-EvidenceIndexVerdict -CommittedSha $s.CommittedSha -BuiltSha $s.BuiltSha -StaleSince $s.StaleSince -Now ([datetimeoffset]::UtcNow) -ReadError $s.ReadError }
    }
}

Describe 'the stale evidence index alarm (t/3003)' -Tag 'unit' {
    Context 'over real repositories' {
        It 'passes, and would close an alarm, when the committed index equals a rebuild' {
            $r = script:Get-Result (script:New-World ([timespan]::FromDays(3)))
            $r.State.ReadError | Should -BeNullOrEmpty
            $r.Result.Verdict | Should -Be 'PASS'
            $r.Result.Action | Should -Be 'close'
        }
        It 'fails when a summary changed more than 24 hours ago and the index did not follow' {
            $w = script:New-World ([timespan]::FromDays(3))
            script:Add-Summary $w ([timespan]::FromHours(30))
            $r = script:Get-Result $w
            $r.Result.Verdict | Should -Be 'FAIL'
            $r.Result.Action | Should -Be 'open'
            $r.Result.Reason | Should -Match 'committed sha256 [0-9a-f]{64}, rebuilt sha256 [0-9a-f]{64}'
        }
        It 'allows exactly 24 hours and nothing over it: <Minutes> min past is <Verdict>' -ForEach @(
            @{ Minutes = 0; Verdict = 'PASS' }
            @{ Minutes = 1; Verdict = 'FAIL' }
        ) {
            $now = [datetimeoffset]::UtcNow
            (Get-EvidenceIndexVerdict -CommittedSha 'a' -BuiltSha 'b' -StaleSince $now.AddHours(-24).AddMinutes(-$Minutes) -Now $now).Verdict | Should -Be $Verdict
        }
        It 'counts the age from the commit that only added a source folder' {
            $w = script:New-World ([timespan]::FromDays(3))
            script:Write-Text (Join-Path $w.Sources 'doc-b' 'notes.txt') 'no metadata.json here'
            script:Save-Repo $w.Sources ([datetimeoffset]::UtcNow.AddHours(-30))
            script:Add-Summary $w ([timespan]::FromHours(2))
            $r = script:Get-Result $w
            $r.Result.Verdict | Should -Be 'FAIL'
            $r.Result.Reason | Should -Match 'stale for 30'
        }
        It 'raises nothing while the change is less than 24 hours old' {
            $w = script:New-World ([timespan]::FromDays(3))
            script:Add-Summary $w ([timespan]::FromHours(2))
            $r = script:Get-Result $w
            $r.Result.Verdict | Should -Be 'PASS'
            $r.Result.Action | Should -Be 'none'
            $r.Result.Reason | Should -BeLike '*within the 24 h*'
        }
        It 'says could not check, never current, when the build fails' {
            $code = script:New-Repo 'code'
            script:Write-Text (Join-Path $code 'scripts' 'build-evidence-index.py') "raise SystemExit('boom')`n"
            script:Save-Repo $code ([datetimeoffset]::UtcNow)
            $r = script:Get-Result (script:New-World ([timespan]::FromDays(3))) $code
            $r.Result.Verdict | Should -Be 'GATE-UNREADABLE'
            $r.Result.Action | Should -Be 'none'
            $r.Result.Reason | Should -BeLike 'could not check: the build failed*boom*'
        }
        It 'says could not check when a repository is missing' {
            $w = script:New-World ([timespan]::FromDays(3))
            $w.Sources = Join-Path $TestDrive 'nowhere'
            (script:Get-Result $w).Result.Verdict | Should -Be 'GATE-UNREADABLE'
        }
    }

    Context 'the script as the workflow runs it' {
        It 'exits 1 and reports could not check for a missing repository' {
            $out = pwsh -NoProfile -File (Join-Path $script:Code 'operations' 'devops' 'Test-EvidenceIndexFreshness.ps1') -DataRepo (Join-Path $TestDrive 'none') -SourcesRepo (Join-Path $TestDrive 'none') -NoIssue 2>&1
            $LASTEXITCODE | Should -Be 1
            "$out" | Should -BeLike '*evidence-index-freshness: GATE-UNREADABLE*could not check*'
        }
    }

    Context 'the alarm issue' {
        BeforeEach {
            $script:Calls = [System.Collections.Generic.List[string]]::new()
            $script:Existing = '[]'
            $script:ViewState = 'OPEN'
            Mock Invoke-EvidenceGh {
                $script:Calls.Add("$($Arguments[0]) $($Arguments[1])")
                switch ($Arguments[1]) {
                    '--paginate' { @($script:Existing | ConvertFrom-Json | ForEach-Object { $_ | ConvertTo-Json -Compress }) -join "`n" }
                    'create' { 'https://github.com/o/r/issues/7' }
                    'view' { "{`"state`":`"$($script:ViewState)`"}" }
                    default { '' }
                }
            }
        }
        It 'creates the issue when there is none' {
            Set-EvidenceIndexAlarm -Action open -Repo 'o/r' -Body 'b'
            $script:Calls | Should -Be @('api --paginate', 'issue create', 'issue view')
        }
        It 'reopens and comments on the closed one instead of creating another' {
            $script:Existing = '[{"number":5,"title":"Data boundary: source_evidence_index.json is stale","state":"CLOSED"}]'
            Set-EvidenceIndexAlarm -Action open -Repo 'o/r' -Body 'b'
            $script:Calls | Should -Be @('api --paginate', 'issue reopen', 'issue comment', 'issue view')
        }
        It 'closes the open one, and does nothing when none is open' {
            Set-EvidenceIndexAlarm -Action close -Repo 'o/r' -Body 'b'
            $script:Calls | Should -Be @('api --paginate')
            $script:Calls.Clear()
            $script:Existing = '[{"number":5,"title":"Data boundary: source_evidence_index.json is stale","state":"OPEN"}]'
            $script:ViewState = 'CLOSED'
            Set-EvidenceIndexAlarm -Action close -Repo 'o/r' -Body 'b'
            $script:Calls | Should -Be @('api --paginate', 'issue close', 'issue view')
        }
        It 'fails when the issue did not reach the wanted state' {
            $script:ViewState = 'CLOSED'
            { Set-EvidenceIndexAlarm -Action open -Repo 'o/r' -Body 'b' } | Should -Throw '*expected OPEN*'
        }
    }
}
