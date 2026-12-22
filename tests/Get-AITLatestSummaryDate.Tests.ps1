# Tag: unit (t/2760)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
}

Describe 'Get-AITLatestSummaryDate (t/2760: summary_updated = regenerated, summary_checked = confirmed current)' -Tag 'unit' {
    It 'takes the later of the two' -ForEach @(
        @{ U = '2026-04-11T20:49:48Z'; C = '2026-12-16T09:43:51Z'; Want = '2026-12-16T09:43:51Z' },
        @{ U = '2026-12-20T00:00:00Z'; C = '2026-12-16T09:43:51Z'; Want = '2026-12-20T00:00:00Z' },
        @{ U = '2026-12-16T09:43:51Z'; C = '2026-12-16T09:43:51Z'; Want = '2026-12-16T09:43:51Z' }
    ) {
        InModuleScope AITriad -Parameters @{ U = $U; C = $C; Want = $Want } {
            param($U, $C, $Want)
            Get-AITLatestSummaryDate -Updated $U -Checked $C | Should -BeExactly $Want
        }
    }
    It 'a missing or empty value loses; both missing is null' {
        InModuleScope AITriad {
            Get-AITLatestSummaryDate -Updated '2026-04-11T20:49:48Z' -Checked $null | Should -BeExactly '2026-04-11T20:49:48Z'
            Get-AITLatestSummaryDate -Updated $null -Checked '2026-12-16T09:43:51Z' | Should -BeExactly '2026-12-16T09:43:51Z'
            Get-AITLatestSummaryDate -Updated '' -Checked '2026-12-16T09:43:51Z' | Should -BeExactly '2026-12-16T09:43:51Z'
            Get-AITLatestSummaryDate -Updated $null -Checked $null | Should -BeNullOrEmpty
        }
    }
    It 'an unparseable value loses to a parseable one' {
        InModuleScope AITriad {
            Get-AITLatestSummaryDate -Updated 'not a date' -Checked '2026-12-16T09:43:51Z' | Should -BeExactly '2026-12-16T09:43:51Z'
            Get-AITLatestSummaryDate -Updated '2026-04-11T20:49:48Z' -Checked 'garbage' | Should -BeExactly '2026-04-11T20:49:48Z'
        }
    }
}

Describe 'Set-BatchDocCurrent writes summary_checked and leaves summary_updated alone (t/2760)' -Tag 'unit' {
    It 'keeps an existing summary_updated and adds summary_checked' {
        $meta = Join-Path ([System.IO.Path]::GetTempPath()) "t2760-$([guid]::NewGuid().ToString('N').Substring(0,8)).json"
        [System.IO.File]::WriteAllText($meta, '{"title":"x","summary_updated":"2026-04-11T20:49:48Z","total_claims":3}')
        try {
            InModuleScope AITriad -Parameters @{ Meta = $meta } {
                param($Meta)
                $docs = [System.Collections.Generic.List[hashtable]]::new()
                $docs.Add(@{ DocId = 'd'; MetaFile = $Meta })
                Set-BatchDocCurrent -Doc $docs -TaxonomyVersion '3.4.0' -Now '2026-12-22T01:02:03Z' 6>$null
            }
            $raw = [System.IO.File]::ReadAllText($meta)
            $raw | Should -Match '"summary_updated":\s*"2026-04-11T20:49:48Z"'
            $raw | Should -Match '"summary_checked":\s*"2026-12-22T01:02:03Z"'
            $raw | Should -Match '"summary_status":\s*"[a-z_]+"'
        } finally { Remove-Item -LiteralPath $meta -Force -ErrorAction SilentlyContinue }
    }
}
