# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2773: an organization's pov_alignment_derived in either stored form: one test per form and one with both present (TL t/2743#3).

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psd1') -Force
    $script:Load = { param($Name) Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '..' 'lib' 'topic' $Name) -Encoding UTF8 | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50 }
    $script:Ai = & $script:Load 'builtin-ai-manifest.json'
    # A pack with other camp keys and prefixes, and no compat entry.
    $script:Plain = { $m = & $script:Load 'builtin-ai-manifest.json'; $m.Remove('compat'); $m['topic']['id'] = 'clean-power'
        $k = 'solar', 'wind', 'tidal'; $p = 'sol', 'win', 'tid'
        for ($i = 0; $i -lt 3; $i++) { $m['camps'][$i]['key'] = $k[$i]; $m['camps'][$i]['prefix'] = $p[$i] }; $m }
    $script:Prov = [pscustomobject]@{ computed_at = '2026-12-22'; edge_count = 3 }
    $script:Rec = { param($n) [pscustomobject]@{ advocates = $n; opposes = 0; n = $n; net_ratio = 1.0 } }
}

Describe 'organization pov_alignment_derived in either form (t/2773)' -Tag 'unit' {
    It "the AI pack stores acc, saf, skp, then provenance, exactly the JSON it always did" {
        $J = InModuleScope AITriad -Parameters @{ M = $script:Ai; R = $script:Rec; P = $script:Prov } {
            param($M, $R, $P)
            $Counts = [ordered]@{ acc = (& $R 1); saf = (& $R 2); skp = (& $R 3) }
            ConvertTo-AITOrgDerivedStored -Manifest $M -CountsByPrefix $Counts -Provenance $P | ConvertTo-Json -Depth 6 -Compress
        }
        $J | Should -Be '{"acc":{"advocates":1,"opposes":0,"n":1,"net_ratio":1.0},"saf":{"advocates":2,"opposes":0,"n":2,"net_ratio":1.0},"skp":{"advocates":3,"opposes":0,"n":3,"net_ratio":1.0},"provenance":{"computed_at":"2026-12-22","edge_count":3}}'
    }
    It 'a pack without an entry stores the camp map one level down, by camp key, then provenance' {
        $J = InModuleScope AITriad -Parameters @{ M = (& $script:Plain); R = $script:Rec; P = $script:Prov } {
            param($M, $R, $P)
            $Counts = [ordered]@{ sol = (& $R 1); win = (& $R 2); tid = (& $R 3) }
            ConvertTo-AITOrgDerivedStored -Manifest $M -CountsByPrefix $Counts -Provenance $P | ConvertTo-Json -Depth 6 -Compress
        }
        $J | Should -BeLike '{"camps":{"solar":{*"wind":{*"tidal":{*}},"provenance":{"computed_at":"2026-12-22","edge_count":3}}'
    }
    It 'reads the AI form, the camp map, and both (the listed names win)' {
        $R = { param($Json) $Json | ConvertFrom-Json }
        $Ai = InModuleScope AITriad -Parameters @{ M = $script:Ai } { param($M) (Read-AITOrgDerivedCamp -Manifest $M -Raw ('{"acc":{"n":1},"provenance":{}}' | ConvertFrom-Json)).Keys -join ',' }
        $Ai | Should -Be 'accelerationist'
        $Map = InModuleScope AITriad -Parameters @{ M = $script:Ai } { param($M) (Read-AITOrgDerivedCamp -Manifest $M -Raw ('{"camps":{"safetyist":{"n":2}},"provenance":{}}' | ConvertFrom-Json)).Keys -join ',' }
        $Map | Should -Be 'safetyist'
        $Both = InModuleScope AITriad -Parameters @{ M = $script:Ai } { param($M) $r = Read-AITOrgDerivedCamp -Manifest $M -Raw ('{"acc":{"n":1},"camps":{"accelerationist":{"n":9}}}' | ConvertFrom-Json); "$($r.Keys -join ',')=$($r['accelerationist'].n)" }
        $Both | Should -Be 'accelerationist=1'
    }
    It 'a pack without an entry reads its camp map, and does not read acc/saf/skp' {
        $Map = InModuleScope AITriad -Parameters @{ M = (& $script:Plain) } { param($M) (Read-AITOrgDerivedCamp -Manifest $M -Raw ('{"camps":{"wind":{"n":2}},"provenance":{}}' | ConvertFrom-Json)).Keys -join ',' }
        $Map | Should -Be 'wind'
        InModuleScope AITriad -Parameters @{ M = (& $script:Plain) } { param($M) (Read-AITOrgDerivedCamp -Manifest $M -Raw ('{"acc":{"n":1}}' | ConvertFrom-Json)).Count } | Should -Be 0
    }
}

Describe 'Invoke-OrgDerivedCampScores counts the pack''s camps (t/2773)' -Tag 'unit' {
    It 'counts edges by the manifest prefixes, not by acc, saf and skp' {
        $Edges = Join-Path $TestDrive 'organization_edges.json'
        @{ edges = @(
                @{ source = 'org-1'; target = 'sol-beliefs-001'; type = 'ADVOCATES_FOR'; status = 'approved' }
                @{ source = 'org-1'; target = 'tid-intentions-002'; type = 'OPPOSES'; status = 'approved' }
                @{ source = 'org-1'; target = 'acc-beliefs-001'; type = 'ADVOCATES_FOR'; status = 'approved' }
            ) } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $Edges -Encoding utf8NoBOM
        InModuleScope AITriad -Parameters @{ M = (& $script:Plain); EdgesPath = $Edges } {
            param($M, $EdgesPath)
            Mock Get-AITriadTopicContext { [pscustomobject]@{ Manifest = $M } }
            Mock Get-OrganizationsStore { [pscustomobject]@{ organizations = @([pscustomobject]@{ id = 'org-1'; name = 'One' }) } }
            $R = Invoke-OrgDerivedCampScores -OrgEdgesPath $EdgesPath 6>$null
            $R.EdgesAfterFilter | Should -Be 2 -Because 'acc- is not a camp of this pack'
            (@($R.Approved['org-1'].Keys) | Sort-Object) -join ',' | Should -Be 'sol,tid,win'
            $R.Approved['org-1']['sol'].NetRatio | Should -Be 1.0
            $R.Approved['org-1']['tid'].NetRatio | Should -Be (-1.0)
            $R.Approved['org-1']['win'].N | Should -Be 0
            (@($R.Distribution.Keys) | Sort-Object) -join ',' | Should -Be 'sol,tid,win'
        }
    }
}
