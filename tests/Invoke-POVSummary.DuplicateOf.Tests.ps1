# Tag: summary (t/1059)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

# t/1059 (PI c-minus): the 14 marked copies lose snapshot.md and raw/ but keep metadata.json and their summary.
# Invoke-POVSummary -DocId <copy> must then say it is a copy and name the canonical document, not fail with a
# bare "snapshot.md not found".

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
}

Describe 'Assert-POVSummaryInput on a marked copy without snapshot.md (t/1059)' -Tag 'summary' {
    BeforeEach {
        $script:Root = Join-Path ([System.IO.Path]::GetTempPath()) ("t1059-" + [guid]::NewGuid().ToString('N'))
        $script:Doc  = Join-Path $script:Root 'sources' 'copy-doc-2026-1'
        New-Item -ItemType Directory -Path $script:Doc -Force | Out-Null
    }
    AfterEach { Remove-Item -Recurse -Force $script:Root -ErrorAction SilentlyContinue }

    It 'names the canonical document when metadata.json carries duplicate_of' {
        '{"id":"copy-doc-2026-1","duplicate_of":"canonical-doc-2026"}' | Set-Content -Path (Join-Path $script:Doc 'metadata.json')
        $thrown = InModuleScope AITriad -Parameters @{ Root = $script:Root; Doc = $script:Doc } {
            param($Root, $Doc)
            $paths = @{ Root = $Root; DocDir = $Doc; SnapshotFile = (Join-Path $Doc 'snapshot.md'); MetadataFile = (Join-Path $Doc 'metadata.json') }
            try { Assert-POVSummaryInput -Paths $paths -DocId 'copy-doc-2026-1' 6>$null 3>$null; 'no throw' } catch { $_.Exception.Message }
        }
        $thrown | Should -Match "marked copy of 'canonical-doc-2026'"
        $thrown | Should -Match "Summarize 'canonical-doc-2026' instead"
    }

    It 'keeps the plain snapshot.md error for a document that is not a copy' {
        '{"id":"copy-doc-2026-1"}' | Set-Content -Path (Join-Path $script:Doc 'metadata.json')
        $thrown = InModuleScope AITriad -Parameters @{ Root = $script:Root; Doc = $script:Doc } {
            param($Root, $Doc)
            $paths = @{ Root = $Root; DocDir = $Doc; SnapshotFile = (Join-Path $Doc 'snapshot.md'); MetadataFile = (Join-Path $Doc 'metadata.json') }
            try { Assert-POVSummaryInput -Paths $paths -DocId 'copy-doc-2026-1' 6>$null 3>$null; 'no throw' } catch { $_.Exception.Message }
        }
        $thrown | Should -Be 'snapshot.md not found for copy-doc-2026-1'
    }

    It 'passes when snapshot.md exists, copy or not' {
        '{"id":"copy-doc-2026-1","duplicate_of":"canonical-doc-2026"}' | Set-Content -Path (Join-Path $script:Doc 'metadata.json')
        'text' | Set-Content -Path (Join-Path $script:Doc 'snapshot.md')
        $thrown = InModuleScope AITriad -Parameters @{ Root = $script:Root; Doc = $script:Doc } {
            param($Root, $Doc)
            $paths = @{ Root = $Root; DocDir = $Doc; SnapshotFile = (Join-Path $Doc 'snapshot.md'); MetadataFile = (Join-Path $Doc 'metadata.json') }
            try { Assert-POVSummaryInput -Paths $paths -DocId 'copy-doc-2026-1' 6>$null 3>$null; 'no throw' } catch { $_.Exception.Message }
        }
        $thrown | Should -Be 'no throw'
    }
}
