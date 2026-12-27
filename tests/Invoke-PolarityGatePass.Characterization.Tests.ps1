# Tag: summary (t/587)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

# Characterization tests (t/587) for two helpers of Invoke-PolarityGatePass.ps1 that are being split to CC <= 10:
# Build-PolarityDirectionalPairs and Resolve-PolarityVerdicts. Written against the pre-refactor behaviour; the entry
# point's own tests (Invoke-PolarityGatePass.Tests.ps1, .Judge.Tests.ps1) run alongside them in the packet.

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: no AI data; the built-in AI topic on an empty root
    $null = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue

    # Builds the pairs for the gated items @{ KeyPoint; POV; NodeId } and returns @{ Pairs; Meta } as plain arrays of
    # property snapshots, so assertions do not depend on the list type.
    function script:BuildPairs {
        param([object[]]$Items, [hashtable]$Text = @{}, [hashtable]$PovMap = @{}, [string[]]$Reps = @('verbatim', 'canonical_proposition', 'attribution_text'))
        InModuleScope AITriad -Parameters @{ I = $Items; T = $Text; P = $PovMap; R = $Reps } {
            param($I, $T, $P, $R)
            $gated = [System.Collections.Generic.List[PSObject]]::new()
            foreach ($i in $I) { $gated.Add([PSCustomObject]@{ KeyPoint = $i.KeyPoint; POV = $i.POV; NodeId = $i.NodeId }) }
            $res = Build-PolarityDirectionalPairs -Gated $gated -NodeTextById $T -PovByPrefix $P -RepNames $R
            [PSCustomObject]@{
                Pairs = @($res.Pairs | ForEach-Object { [PSCustomObject]@{ Id = $_.Id; ClaimProp = $_.ClaimProp; NodeProp = $_.NodeProp; ClaimPov = $_.ClaimPov; NodePov = $_.NodePov } })
                Meta  = @($res.PairMeta | ForEach-Object { [PSCustomObject]@{ KpIndex = $_.KpIndex; Rep = $_.Rep } })
            }
        }
    }

    function script:Item($Kp, [string]$Pov = 'accelerationist', [string]$NodeId = 'acc-x-001') {
        [PSCustomObject]@{ KeyPoint = $Kp; POV = $Pov; NodeId = $NodeId }
    }

    # Resolves verdicts for pairs (index-aligned with $Meta) and returns @{ Counts; Opposes }.
    function script:Resolve {
        param([object[]]$Pairs, [object[]]$Meta, $Verdicts, [hashtable]$Counts = $null)
        if ($null -eq $Counts) { $Counts = @{ opposes = 0; agrees = 0; unrelated = 0; unresolved = 0 } }
        InModuleScope AITriad -Parameters @{ P = $Pairs; M = $Meta; V = $Verdicts; C = $Counts } {
            param($P, $M, $V, $C)
            $pl = [System.Collections.Generic.List[PSObject]]::new(); foreach ($x in $P) { $pl.Add([PSCustomObject]$x) }
            $ml = [System.Collections.Generic.List[PSObject]]::new(); foreach ($x in $M) { $ml.Add([PSCustomObject]$x) }
            $opp = Resolve-PolarityVerdicts -Pairs $pl -PairMeta $ml -Verdicts $V -Counts $C
            [PSCustomObject]@{ Counts = $C; Opposes = $opp }
        }
    }

    function script:Pair([string]$Claim = 'c', [string]$Node = 'n', [string]$ClaimPov = 'cp', [string]$NodePov = 'np') {
        [PSCustomObject]@{ ClaimProp = $Claim; NodeProp = $Node; ClaimPov = $ClaimPov; NodePov = $NodePov }
    }
    function script:Meta([int]$Kp, [string]$Rep = 'verbatim') { [PSCustomObject]@{ KpIndex = $Kp; Rep = $Rep } }
}

Describe 'Build-PolarityDirectionalPairs' {
    It 'builds nothing for an empty gated list' {
        $r = script:BuildPairs @()
        $r.Pairs.Count | Should -Be 0
        $r.Meta.Count | Should -Be 0
    }

    It 'builds one pair per present representation, in RepNames order, index-aligned with the meta' {
        $kp = [PSCustomObject]@{ verbatim = 'V text'; canonical_proposition = 'C text'; attribution_text = 'A text' }
        $r = script:BuildPairs @(script:Item $kp)
        ($r.Pairs | ForEach-Object { $_.ClaimProp }) | Should -Be @('V text', 'C text', 'A text')
        ($r.Pairs | ForEach-Object { $_.Id }) | Should -Be @(0, 1, 2)
        ($r.Meta | ForEach-Object { $_.Rep }) | Should -Be @('verbatim', 'canonical_proposition', 'attribution_text')
        ($r.Meta | ForEach-Object { $_.KpIndex }) | Should -Be @(0, 0, 0)
    }

    It 'follows the order of RepNames it is given' {
        $kp = [PSCustomObject]@{ verbatim = 'V'; attribution_text = 'A' }
        $r = script:BuildPairs @(script:Item $kp) -Reps @('attribution_text', 'verbatim')
        ($r.Meta | ForEach-Object { $_.Rep }) | Should -Be @('attribution_text', 'verbatim')
    }

    It 'skips a representation that is missing, null, empty or whitespace' {
        $kp = [PSCustomObject]@{ verbatim = $null; canonical_proposition = '   '; attribution_text = 'kept' }
        $r = script:BuildPairs @(script:Item $kp)
        $r.Pairs.Count | Should -Be 1
        $r.Pairs[0].ClaimProp | Should -BeExactly 'kept'
        $r.Meta[0].Rep | Should -Be 'attribution_text'
        (script:BuildPairs @(script:Item ([PSCustomObject]@{ other = 'x' }))).Pairs.Count | Should -Be 0
        (script:BuildPairs @(script:Item ([PSCustomObject]@{ verbatim = '' }))).Pairs.Count | Should -Be 0
    }

    It 'joins an array of spans with one space' {
        $kp = [PSCustomObject]@{ verbatim = @('span one', 'span two', 'span three') }
        $r = script:BuildPairs @(script:Item $kp)
        $r.Pairs[0].ClaimProp | Should -BeExactly 'span one span two span three'
    }

    It 'skips an array whose spans join to blank' {
        $kp = [PSCustomObject]@{ verbatim = @(' ', '') }
        (script:BuildPairs @(script:Item $kp)).Pairs.Count | Should -Be 0
    }

    It 'casts a non-string, non-array value to its string form' {
        $kp = [PSCustomObject]@{ verbatim = 42 }
        (script:BuildPairs @(script:Item $kp)).Pairs[0].ClaimProp | Should -BeExactly '42'
    }

    It 'numbers pairs across key points and records the key point index' {
        $a = [PSCustomObject]@{ verbatim = 'a1'; attribution_text = 'a2' }
        $b = [PSCustomObject]@{ verbatim = 'b1' }
        $r = script:BuildPairs @((script:Item $a), (script:Item $b))
        ($r.Pairs | ForEach-Object { $_.Id }) | Should -Be @(0, 1, 2)
        ($r.Meta | ForEach-Object { $_.KpIndex }) | Should -Be @(0, 0, 1)
        ($r.Pairs | ForEach-Object { $_.ClaimProp }) | Should -Be @('a1', 'a2', 'b1')
    }

    It 'uses the node text for the node id, or an empty string when the node has none' {
        $kp = [PSCustomObject]@{ verbatim = 'V' }
        (script:BuildPairs @(script:Item $kp 'p' 'acc-x-001') -Text @{ 'acc-x-001' = 'NODE TEXT' }).Pairs[0].NodeProp | Should -BeExactly 'NODE TEXT'
        (script:BuildPairs @(script:Item $kp 'p' 'acc-x-001') -Text @{ 'other' = 'x' }).Pairs[0].NodeProp | Should -BeExactly ''
    }

    It 'resolves the node POV from the id prefix acc, saf or skp' {
        $kp = [PSCustomObject]@{ verbatim = 'V' }
        $map = @{ acc = 'accelerationist'; saf = 'safetyist'; skp = 'skeptic' }
        (script:BuildPairs @(script:Item $kp 'p' 'acc-x-001') -PovMap $map).Pairs[0].NodePov | Should -Be 'accelerationist'
        (script:BuildPairs @(script:Item $kp 'p' 'saf-x-001') -PovMap $map).Pairs[0].NodePov | Should -Be 'safetyist'
        (script:BuildPairs @(script:Item $kp 'p' 'skp-x-001') -PovMap $map).Pairs[0].NodePov | Should -Be 'skeptic'
    }

    It 'leaves the node POV empty for another prefix, an unanchored prefix or a prefix missing from the map' {
        $kp = [PSCustomObject]@{ verbatim = 'V' }
        $map = @{ acc = 'accelerationist'; cc = 'cross' }
        (script:BuildPairs @(script:Item $kp 'p' 'cc-x-001') -PovMap $map).Pairs[0].NodePov | Should -BeExactly ''
        (script:BuildPairs @(script:Item $kp 'p' 'xacc-001') -PovMap $map).Pairs[0].NodePov | Should -BeExactly ''
        (script:BuildPairs @(script:Item $kp 'p' 'saf-x-001') -PovMap $map).Pairs[0].NodePov | Should -BeExactly ''
        (script:BuildPairs @(script:Item $kp 'p' 'acc-x-001') -PovMap @{}).Pairs[0].NodePov | Should -BeExactly ''
    }

    It 'carries the claim POV as a string' {
        $kp = [PSCustomObject]@{ verbatim = 'V' }
        (script:BuildPairs @(script:Item $kp 'safetyist')).Pairs[0].ClaimPov | Should -BeExactly 'safetyist'
    }
}

Describe 'Resolve-PolarityVerdicts' {
    It 'returns an empty table and zero counts for no pairs' {
        $r = script:Resolve @() @() @()
        $r.Opposes.Count | Should -Be 0
        $r.Counts.opposes | Should -Be 0
        $r.Counts.unresolved | Should -Be 0
    }

    It 'tallies each known direction' {
        $pairs = @((script:Pair), (script:Pair), (script:Pair), (script:Pair))
        $meta = @((script:Meta 0), (script:Meta 1), (script:Meta 2), (script:Meta 3))
        $verdicts = @(
            [PSCustomObject]@{ Id = 0; Direction = 'agrees' }, [PSCustomObject]@{ Id = 1; Direction = 'unrelated' },
            [PSCustomObject]@{ Id = 2; Direction = 'opposes'; Confidence = 0.5 }, [PSCustomObject]@{ Id = 3; Direction = 'agrees' })
        $r = script:Resolve $pairs $meta $verdicts
        $r.Counts.agrees | Should -Be 2
        $r.Counts.unrelated | Should -Be 1
        $r.Counts.opposes | Should -Be 1
        $r.Counts.unresolved | Should -Be 0
    }

    It 'counts a pair without a verdict as unresolved' {
        $r = script:Resolve @((script:Pair), (script:Pair)) @((script:Meta 0), (script:Meta 1)) @([PSCustomObject]@{ Id = 1; Direction = 'agrees' })
        $r.Counts.unresolved | Should -Be 1
        $r.Counts.agrees | Should -Be 1
    }

    It 'counts an unknown or empty direction as unresolved' {
        $verdicts = @([PSCustomObject]@{ Id = 0; Direction = 'sideways' }, [PSCustomObject]@{ Id = 1; Direction = $null })
        $r = script:Resolve @((script:Pair), (script:Pair)) @((script:Meta 0), (script:Meta 1)) $verdicts
        $r.Counts.unresolved | Should -Be 2
        $r.Opposes.Count | Should -Be 0
    }

    It 'counts everything as unresolved when there are no verdicts' {
        $r = script:Resolve @((script:Pair), (script:Pair)) @((script:Meta 0), (script:Meta 1)) @()
        $r.Counts.unresolved | Should -Be 2
    }

    It 'accepts a verdict id given as a string' {
        $r = script:Resolve @((script:Pair)) @((script:Meta 0)) @([PSCustomObject]@{ Id = '0'; Direction = 'agrees' })
        $r.Counts.agrees | Should -Be 1
    }

    It 'adds a direction missing from the counts to unresolved' {
        $r = script:Resolve @((script:Pair)) @((script:Meta 0)) @([PSCustomObject]@{ Id = 0; Direction = 'agrees' }) @{ opposes = 0; unresolved = 0 }
        $r.Counts.unresolved | Should -Be 1
    }

    It 'records an opposing pair with its texts, POVs, rep and confidence' {
        $pairs = @((script:Pair 'CLAIM' 'NODE' 'claimpov' 'nodepov'))
        $r = script:Resolve $pairs @((script:Meta 3 'attribution_text')) @([PSCustomObject]@{ Id = 0; Direction = 'opposes'; Confidence = 0.8 })
        $r.Opposes.Count | Should -Be 1
        $o = $r.Opposes[3]
        $o.Conf | Should -Be 0.8
        $o.Rep | Should -BeExactly 'attribution_text'
        $o.Claim | Should -BeExactly 'CLAIM'
        $o.NodeProp | Should -BeExactly 'NODE'
        $o.ClaimPov | Should -BeExactly 'claimpov'
        $o.NodePov | Should -BeExactly 'nodepov'
        $o.Conf | Should -BeOfType ([double])
    }

    It 'uses 0.0 when the opposing verdict has no Confidence' {
        $r = script:Resolve @((script:Pair)) @((script:Meta 0)) @([PSCustomObject]@{ Id = 0; Direction = 'opposes' })
        $r.Opposes[0].Conf | Should -Be 0.0
        $r.Opposes[0].Conf | Should -BeOfType ([double])
    }

    It 'keeps the strongest opposing representation per key point' {
        $pairs = @((script:Pair 'low' 'n' 'a' 'b'), (script:Pair 'high' 'n' 'a' 'b'), (script:Pair 'mid' 'n' 'a' 'b'))
        $meta = @((script:Meta 0 'verbatim'), (script:Meta 0 'canonical_proposition'), (script:Meta 0 'attribution_text'))
        $verdicts = @(
            [PSCustomObject]@{ Id = 0; Direction = 'opposes'; Confidence = 0.3 },
            [PSCustomObject]@{ Id = 1; Direction = 'opposes'; Confidence = 0.9 },
            [PSCustomObject]@{ Id = 2; Direction = 'opposes'; Confidence = 0.6 })
        $r = script:Resolve $pairs $meta $verdicts
        $r.Opposes.Count | Should -Be 1
        $r.Opposes[0].Conf | Should -Be 0.9
        $r.Opposes[0].Claim | Should -BeExactly 'high'
        $r.Opposes[0].Rep | Should -BeExactly 'canonical_proposition'
        $r.Counts.opposes | Should -Be 3
    }

    It 'keeps the first of two equally confident opposing representations' {
        $pairs = @((script:Pair 'first'), (script:Pair 'second'))
        $meta = @((script:Meta 0 'verbatim'), (script:Meta 0 'attribution_text'))
        $verdicts = @([PSCustomObject]@{ Id = 0; Direction = 'opposes'; Confidence = 0.7 }, [PSCustomObject]@{ Id = 1; Direction = 'opposes'; Confidence = 0.7 })
        $r = script:Resolve $pairs $meta $verdicts
        $r.Opposes[0].Claim | Should -BeExactly 'first'
    }

    It 'replaces a zero-confidence opposition with a stronger one' {
        $pairs = @((script:Pair 'none'), (script:Pair 'some'))
        $meta = @((script:Meta 0 'verbatim'), (script:Meta 0 'attribution_text'))
        $verdicts = @([PSCustomObject]@{ Id = 0; Direction = 'opposes' }, [PSCustomObject]@{ Id = 1; Direction = 'opposes'; Confidence = 0.1 })
        $r = script:Resolve $pairs $meta $verdicts
        $r.Opposes[0].Claim | Should -BeExactly 'some'
    }

    It 'tracks each key point separately' {
        $pairs = @((script:Pair 'k0'), (script:Pair 'k1'))
        $meta = @((script:Meta 0), (script:Meta 1))
        $verdicts = @([PSCustomObject]@{ Id = 0; Direction = 'opposes'; Confidence = 0.2 }, [PSCustomObject]@{ Id = 1; Direction = 'opposes'; Confidence = 0.4 })
        $r = script:Resolve $pairs $meta $verdicts
        $r.Opposes.Count | Should -Be 2
        $r.Opposes[0].Claim | Should -BeExactly 'k0'
        $r.Opposes[1].Claim | Should -BeExactly 'k1'
    }

    It 'records no opposition for agrees, unrelated or unresolved pairs' {
        $pairs = @((script:Pair), (script:Pair), (script:Pair))
        $meta = @((script:Meta 0), (script:Meta 1), (script:Meta 2))
        $verdicts = @([PSCustomObject]@{ Id = 0; Direction = 'agrees'; Confidence = 0.99 }, [PSCustomObject]@{ Id = 1; Direction = 'unrelated'; Confidence = 0.99 })
        (script:Resolve $pairs $meta $verdicts).Opposes.Count | Should -Be 0
    }

    It 'mutates the counts table it is given in place' {
        $counts = @{ opposes = 5; agrees = 0; unrelated = 0; unresolved = 0 }
        $null = script:Resolve @((script:Pair)) @((script:Meta 0)) @([PSCustomObject]@{ Id = 0; Direction = 'opposes'; Confidence = 1 }) $counts
        $counts.opposes | Should -Be 6
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}
