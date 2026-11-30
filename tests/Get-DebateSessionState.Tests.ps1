# Tag: debate (t/2330)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

# t/879: these tests used to read a real debates/debate-*.json from the data repo. t/651 removed those files,
# so after t/875 the happy path skipped everywhere, CI included. They now build a one-file data root in TestDrive,
# so the cmdlet keeps coverage on every machine and never depends on the live data repo.

BeforeAll {
    $ModulePath = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1'
    Import-Module $ModulePath -Force -WarningAction SilentlyContinue

    # The cmdlet joins -DataRoot with the configured debates_dir, so the fixture uses the same relative dir.
    $debatesRel = & (Get-Module AITriad) { Initialize-DataConfig; $script:DataConfig.debates_dir }
    if ([System.IO.Path]::IsPathRooted($debatesRel)) { $debatesRel = 'debates' }

    $script:FixtureRoot = Join-Path $TestDrive 'data'
    $script:FixtureDir  = Join-Path $script:FixtureRoot $debatesRel
    New-Item -ItemType Directory -Path $script:FixtureDir -Force | Out-Null

    $script:SampleId   = '0f6c2a9e-1b7d-4c3a-9e2f-5a8b7c6d4e3f'
    $script:SamplePath = Join-Path $script:FixtureDir "debate-$($script:SampleId).json"
    [ordered]@{
        id         = $script:SampleId
        phase      = 'closing'
        run_id     = 'run-t879'
        updated_at = '2026-11-30T12:00:00Z'
        transcript = @(
            @{ speaker = 'prometheus'; text = 'Opening.' }
            @{ speaker = 'sentinel';   text = 'Rebuttal.' }
            @{ speaker = 'cassandra';  text = 'Cross-examination.' }
        )
    } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $script:SamplePath -Encoding utf8

    # A second debate with none of the optional fields, for the defaults.
    $script:BareId = 'bare-t879'
    '{"id":"bare-t879"}' | Set-Content -LiteralPath (Join-Path $script:FixtureDir "debate-$($script:BareId).json") -Encoding utf8
}

Describe 'Get-DebateSessionState' -Tag 'debate' {

    It 'Returns a result for a valid debate ID' {
        Get-DebateSessionState -DebateId $script:SampleId -DataRoot $script:FixtureRoot | Should -Not -BeNullOrEmpty
    }

    It 'Result has all required output fields' {
        $result = Get-DebateSessionState -DebateId $script:SampleId -DataRoot $script:FixtureRoot
        foreach ($name in 'DebateId', 'Phase', 'TranscriptLength', 'RunId', 'UpdatedAt', 'PayloadBytes', 'FilePath') {
            $result.PSObject.Properties.Name | Should -Contain $name
        }
    }

    It 'Reads phase, run id, updated time and transcript length from the file' {
        $result = Get-DebateSessionState -DebateId $script:SampleId -DataRoot $script:FixtureRoot
        $result.Phase            | Should -Be 'closing'
        $result.RunId            | Should -Be 'run-t879'
        # ConvertFrom-Json turns an ISO time into a DateTime, and the cmdlet's [string] cast formats it with the
        # invariant culture (MM/dd/yyyy), so only the instant is asserted here, parsed the same way.
        [datetime]::Parse($result.UpdatedAt, [cultureinfo]::InvariantCulture).ToString('yyyy-MM-dd HH:mm') | Should -Be '2026-11-30 12:00'
        $result.TranscriptLength | Should -Be 3
    }

    It 'Defaults missing optional fields to null and the transcript length to 0' {
        $result = Get-DebateSessionState -DebateId $script:BareId -DataRoot $script:FixtureRoot
        $result.Phase            | Should -BeNullOrEmpty
        $result.RunId            | Should -BeNullOrEmpty
        $result.UpdatedAt        | Should -BeNullOrEmpty
        $result.TranscriptLength | Should -Be 0
    }

    It 'DebateId in output matches input (without debate- prefix)' {
        (Get-DebateSessionState -DebateId $script:SampleId -DataRoot $script:FixtureRoot).DebateId | Should -Be $script:SampleId
    }

    It 'Accepts debate- prefix and strips it' {
        (Get-DebateSessionState -DebateId "debate-$($script:SampleId)" -DataRoot $script:FixtureRoot).DebateId | Should -Be $script:SampleId
    }

    It 'FilePath is the fixture file' {
        $result = Get-DebateSessionState -DebateId $script:SampleId -DataRoot $script:FixtureRoot
        $result.FilePath | Should -Be (Get-Item -LiteralPath $script:SamplePath).FullName
    }

    It 'PayloadBytes is the file size' {
        $result = Get-DebateSessionState -DebateId $script:SampleId -DataRoot $script:FixtureRoot
        $result.PayloadBytes | Should -Be (Get-Item -LiteralPath $script:SamplePath).Length
    }

    It 'Throws ActionableError for unknown debate ID' {
        { Get-DebateSessionState -DebateId '00000000-0000-0000-0000-000000000000' -DataRoot $script:FixtureRoot } |
            Should -Throw '*Debate file not found*'
    }

    It 'Accepts pipeline input' {
        ($script:SampleId | Get-DebateSessionState -DataRoot $script:FixtureRoot).DebateId | Should -Be $script:SampleId
    }

    It 'Resolves the data root from AI_TRIAD_DATA_ROOT when -DataRoot is not given' {
        $saved = $env:AI_TRIAD_DATA_ROOT
        try {
            $env:AI_TRIAD_DATA_ROOT = $script:FixtureRoot
            (Get-DebateSessionState -DebateId $script:SampleId).FilePath | Should -Be (Get-Item -LiteralPath $script:SamplePath).FullName
        }
        finally { $env:AI_TRIAD_DATA_ROOT = $saved }
    }
}
