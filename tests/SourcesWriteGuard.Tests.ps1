# t/2967: a redirected or test run does not write metadata.json or _index.json into the real sources checkout.

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
}

AfterAll { Exit-IsolatedDataRoot }

Describe 'Test-SourcesWriteAllowed (t/2967)' {
    BeforeAll {
        # Stands for the configured sources checkout and the configured data root; nothing here touches the real ones.
        $script:Real = Join-Path $script:IsoRoot 'real-sources'
        $script:Meta = Join-Path $script:Real 'doc' 'metadata.json'
        $script:ConfiguredData = Join-Path $script:IsoRoot 'configured-data'
    }

    It '<Case>: allowed is <Expected>' -ForEach @(
        @{ Case = 'redirected data root, sources root not set'; Pester = $false; Sources = $null; Redirected = $true; Expected = $false }
        @{ Case = 'redirected data root, sources root set explicitly'; Pester = $false; Sources = 'set'; Redirected = $true; Expected = $true }
        @{ Case = 'the configured data root'; Pester = $false; Sources = $null; Redirected = $false; Expected = $true }
        @{ Case = 'a test run, even with the sources root set'; Pester = $true; Sources = 'set'; Redirected = $false; Expected = $false }
    ) {
        InModuleScope AITriad -Parameters @{ Real = $script:Real; Meta = $script:Meta; Configured = $script:ConfiguredData; Pester_ = $Pester; Sources = $Sources; Redirected = $Redirected; Expected = $Expected } {
            Mock Get-ConfiguredSourcesRoot { $Real }
            Mock Test-IsPesterRun { $Pester_ }
            Mock Get-DataRoot { if ($IgnoreEnvOverride) { $Configured } elseif ($Redirected) { "$Configured-elsewhere" } else { $Configured } }
            $saved = $env:AI_TRIAD_SOURCES_ROOT
            try {
                $env:AI_TRIAD_SOURCES_ROOT = if ($Sources) { $Real } else { $null }
                Test-SourcesWriteAllowed -Path $Meta -WarningAction SilentlyContinue | Should -Be $Expected
            }
            finally { $env:AI_TRIAD_SOURCES_ROOT = $saved }
        }
    }

    It 'always allows a path outside the configured sources checkout' {
        InModuleScope AITriad -Parameters @{ Real = $script:Real; Other = (Join-Path $script:IsoRoot 'real-sources-2' 'm.json') } {
            Mock Get-ConfiguredSourcesRoot { $Real }
            Test-SourcesWriteAllowed -Path $Other | Should -BeTrue
        }
    }

    It 'Update-AITSourceIndex leaves a refused index alone' {
        InModuleScope AITriad -Parameters @{ Real = $script:Real } {
            $null = New-Item -ItemType Directory -Force -Path (Join-Path $Real 'doc')
            Set-Content -LiteralPath (Join-Path $Real 'doc' 'metadata.json') -Value '{"id":"doc","title":"T"}'
            Set-Content -LiteralPath (Join-Path $Real '_index.json') -Value 'untouched'
            Mock Get-SourcesDir { $Real }
            Mock Get-ConfiguredSourcesRoot { $Real }
            Update-AITSourceIndex -Quiet -WarningAction SilentlyContinue
            Get-Content -LiteralPath (Join-Path $Real '_index.json') -Raw | Should -BeLike 'untouched*'
        }
    }
}

Describe 'Writers that ask the guard (t/2973)' {
    BeforeEach {
        $script:Guarded = Join-Path $script:IsoRoot "guarded-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $script:Guarded '_inbox')
    }

    It 'Import-AITriadDocument -Inbox writes no document and keeps the file when the write is refused' {
        $file = Join-Path $script:Guarded '_inbox' 'a-study.md'
        Set-Content -LiteralPath $file -Value ("# A study`n`n" + ((1..100 | ForEach-Object { "word$_" }) -join ' '))
        InModuleScope AITriad -Parameters @{ Sources = $script:Guarded } {
            Mock Get-SourcesDir { $Sources }
            Mock Get-ConfiguredSourcesRoot { $Sources }
            Mock Add-ToSummaryQueue { }
            Mock Update-AITSourceIndex { }
            Import-AITriadDocument -Inbox -SkipAiMeta -SkipWayback -NoSummarize -WarningAction SilentlyContinue 6>$null
            Should -Invoke Add-ToSummaryQueue -Times 0 -Exactly
        }
        Test-Path -LiteralPath $file | Should -BeTrue
        @(Get-ChildItem -LiteralPath $script:Guarded -Directory | Where-Object Name -notlike '_*' | ForEach-Object Name) -join ',' | Should -BeNullOrEmpty
    }

    It 'Set-BatchDocCurrent does not say Marked current after a refused write' {
        $meta = Join-Path $script:Guarded 'metadata.json'
        Set-Content -LiteralPath $meta -Value '{"id":"doc"}'
        InModuleScope AITriad -Parameters @{ Sources = $script:Guarded; Meta = $meta } {
            Mock Get-ConfiguredSourcesRoot { $Sources }
            Mock Get-SummaryStatusForClaimCount { @{ Status = 'current' } }
            Mock Write-Info { }
            $docs = [System.Collections.Generic.List[hashtable]]::new()
            $docs.Add(@{ DocId = 'doc'; MetaFile = $Meta })
            Set-BatchDocCurrent -Doc $docs -TaxonomyVersion '1' -Now '2026-12-23T00:00:00Z' -WarningAction SilentlyContinue
            Should -Invoke Write-Info -Times 0 -Exactly
        }
        (Get-Content -LiteralPath $meta -Raw).Trim() | Should -Be '{"id":"doc"}'
    }
}
