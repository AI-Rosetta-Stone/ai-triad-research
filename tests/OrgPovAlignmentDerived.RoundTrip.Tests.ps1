# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2773: a fixture pack (other camps, no compat entry) round-trips through the stored file form.

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psd1') -Force
    $script:Plain = { $m = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '..' 'lib' 'topic' 'builtin-ai-manifest.json') -Encoding UTF8 | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50
        $m.Remove('compat'); $m['topic']['id'] = 'clean-power'
        $k = 'solar', 'wind', 'tidal'; $p = 'sol', 'win', 'tid'
        for ($i = 0; $i -lt 3; $i++) { $m['camps'][$i]['key'] = $k[$i]; $m['camps'][$i]['prefix'] = $p[$i] }; $m }
}

Describe 'organization pov_alignment_derived round trip for a fixture pack (t/2773)' -Tag 'unit' {
    It 'writes the camp map to JSON and reads the same records back by camp key' {
        $File = Join-Path $TestDrive 'derived.json'
        InModuleScope AITriad -Parameters @{ M = (& $script:Plain); File = $File } {
            param($M, $File)
            $Counts = [ordered]@{ sol = [pscustomobject]@{ advocates = 2; opposes = 0; n = 2; net_ratio = 1.0 }; tid = [pscustomobject]@{ advocates = 0; opposes = 1; n = 1; net_ratio = -1.0 } }
            ConvertTo-AITOrgDerivedStored -Manifest $M -CountsByPrefix $Counts -Provenance ([pscustomobject]@{ edge_count = 3 }) | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $File -Encoding utf8NoBOM
            $Read = Read-AITOrgDerivedCamp -Manifest $M -Raw (Get-Content -Raw -LiteralPath $File | ConvertFrom-Json)
            ($Read.Keys | Sort-Object) -join ',' | Should -Be 'solar,tidal'
            $Read['solar'].advocates | Should -Be 2
            $Read['tidal'].net_ratio | Should -Be (-1)
        }
    }
}
