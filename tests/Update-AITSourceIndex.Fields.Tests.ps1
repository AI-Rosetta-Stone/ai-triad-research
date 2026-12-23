# t/2967#5: the index keeps metadata's unmapped_concepts and writes tags as lists.

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue

    $sources = Join-Path $script:IsoRoot 'sources'
    foreach ($doc in @(
            @{ id = 'one'; title = 'T'; total_claims = 2; unmapped_concepts = 3; pov_tags = @('skeptic'); topic_tags = @('law') }
            @{ id = 'none'; title = 'T'; total_claims = 1; pov_tags = $null }
        )) {
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $sources $doc.id)
        $doc | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $sources $doc.id 'metadata.json') -Encoding utf8NoBOM
    }
    Update-AITSourceIndex -Quiet
    $script:Raw = Get-Content -Raw -LiteralPath (Join-Path $sources '_index.json')
    $script:Index = @{}
    foreach ($e in ($script:Raw | ConvertFrom-Json).sources) { $script:Index[$e.id] = $e }
}

AfterAll { Exit-IsolatedDataRoot }

Describe 'Update-AITSourceIndex fields (t/2967)' {
    It 'keeps unmapped_concepts, which PowerShell 7 reads as [long]' {
        $script:Index['one'].unmapped_concepts | Should -Be 3
    }
    It 'writes a single tag as a one-item list' {
        $script:Raw | Should -Match '"pov_tags":\s*\[\s*"skeptic"\s*\]'
        $script:Raw | Should -Match '"topic_tags":\s*\[\s*"law"\s*\]'
    }
    It 'writes no tags as an empty list, never null' {
        $script:Raw | Should -Not -Match '"(pov|topic)_tags":\s*(null|\[\s*null)'
        @($script:Index['none'].pov_tags).Count | Should -Be 0
    }
}
