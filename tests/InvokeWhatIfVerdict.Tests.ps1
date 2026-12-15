# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/947: deploy/azure/Invoke-WhatIfVerdict.ps1 writes the verdict file that Deploy-TaxEditorRelease checks.
# Fixtures are small hand-built what-if results; the last block feeds the generator's output to the cmdlet's own
# Get-ReleaseVerdictProblem so the two sides cannot drift apart.

BeforeAll {
    $script:Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
    $script:Script = Join-Path $script:Root 'deploy' 'azure' 'Invoke-WhatIfVerdict.ps1'
    $env:AITRIAD_WHATIF_VERDICT_LIB = '1'
    . $script:Script -Sha ('a' * 40) -Author x -Ticket t/1
    Remove-Item Env:\AITRIAD_WHATIF_VERDICT_LIB

    $script:Sha = 'c' * 40
    $script:Ctl = 'b' * 40
    $script:Now = [datetime]::new(2026, 12, 1, 12, 0, 0, [DateTimeKind]::Utc)

    function script:Change([string]$Id, [string]$Type, $Delta = @()) {
        [pscustomobject]@{ resourceId = "/subscriptions/00000000-0000-0000-0000-000000000001/resourceGroups/ai-triad/providers/$Id"; changeType = $Type; delta = @($Delta) }
    }
    function script:Delta([string]$Path, [string]$Kind, $Before = $null, $After = $null) {
        [pscustomobject]@{ path = $Path; propertyChangeType = $Kind; before = $Before; after = $After; children = @() }
    }
    function script:WhatIf($Changes) { [pscustomobject]@{ changes = @($Changes) } }

    $script:Policy = 'Microsoft.Storage/storageAccounts/stg/managementPolicies/default'
    # baseline noise that appears identically in both runs
    $script:Noise = script:Change 'Microsoft.App/containerApps/taxonomy-editor' 'Modify' @((script:Delta 'properties.template.containers' 'Modify' 'x' 'y'))
    $script:Same = script:WhatIf @($script:Noise, (script:Change 'Microsoft.KeyVault/vaults/kv' 'NoChange'))

    function script:Verdict($Candidate, [hashtable[]]$Intended = @()) {
        New-WhatIfVerdict -ControlWhatIf $script:Same -CandidateWhatIf $Candidate -Sha $script:Sha -ControlSha $script:Ctl `
            -ProdRevision 'taxonomy-editor--deploy-b-1' -Author 'agent-id' -Ticket 't/838' -ResourceGroup 'ai-triad' -Intended $Intended -Now $script:Now
    }
}

Describe 'the diff is candidate against control, not against live' {
    It 'identical what-ifs give no changed resources and PASS' {
        $v = script:Verdict $script:Same
        $v.changedResources.Count | Should -Be 0
        $v.verdict | Should -Be 'PASS'
        $v.keyVaultTouched | Should -BeFalse
    }

    It 'a new resource is reported once as Create, and a matching Intended makes it PASS with the ticket' {
        $cand = script:WhatIf @($script:Noise, (script:Change 'Microsoft.Storage/storageAccounts/stg/blobServices/default/containers/staging-overlay-state' 'Create'))
        $v = script:Verdict $cand @(@{ Resource = '*containers/staging-overlay-state'; Ticket = 't/554' })
        $v.changedResources.Count | Should -Be 1
        $v.changedResources[0].change | Should -Be 'Create'
        $v.changedResources[0].intended | Should -BeTrue
        $v.changedResources[0].ticket | Should -Be 't/554'
        $v.verdict | Should -Be 'PASS'
    }

    It 'array-index paths collapse so rules.4 and rules.5 are one path' {
        $cand = script:WhatIf @($script:Noise, (script:Change $script:Policy 'Modify' @((script:Delta 'properties.policy.rules.4' 'Create'), (script:Delta 'properties.policy.rules.5' 'Create'))))
        $v = script:Verdict $cand @(@{ Resource = "*$($script:Policy)"; Ticket = 't/838' })
        $v.changedResources[0].paths | Should -Be @('properties.policy.rules[]')
    }

    It 'a value change under an unchanged path is still a difference (values are hashed)' {
        $ctl = script:WhatIf @((script:Change $script:Policy 'Modify' @((script:Delta 'properties.x' 'Modify' 1 2))))
        $cand = script:WhatIf @((script:Change $script:Policy 'Modify' @((script:Delta 'properties.x' 'Modify' 1 3))))
        $v = New-WhatIfVerdict -ControlWhatIf $ctl -CandidateWhatIf $cand -Sha $script:Sha -ControlSha $script:Ctl -Author a -Ticket t/1 -ResourceGroup rg -Now $script:Now
        $v.changedResources.Count | Should -Be 1
    }

    It 'real what-if shapes: a null delta, and delta entries with no path or before/after, do not throw' {
        $odd = [pscustomobject]@{ resourceId = '/subscriptions/00000000-0000-0000-0000-000000000001/resourceGroups/ai-triad/providers/Microsoft.X/y/z'; changeType = 'Modify'; delta = @($null, [pscustomobject]@{ propertyChangeType = 'Array' }) }
        $nul = [pscustomobject]@{ resourceId = '/subscriptions/00000000-0000-0000-0000-000000000001/resourceGroups/ai-triad/providers/Microsoft.X/y/n'; changeType = 'Create'; delta = $null }
        { ConvertTo-WhatIfLeafMap (script:WhatIf @($odd, $nul)) } | Should -Not -Throw
        (ConvertTo-WhatIfLeafMap (script:WhatIf @($nul)))['Microsoft.X/y/n'].Leaves.Keys | Should -Contain '(resource)|Create|'
    }

    It 'nested delta children are walked' {
        $parent = [pscustomobject]@{ path = 'properties'; propertyChangeType = 'Modify'; before = $null; after = $null; children = @((script:Delta 'a.b' 'Create')) }
        $cand = script:WhatIf @((script:Change $script:Policy 'Modify' @($parent)))
        $v = New-WhatIfVerdict -ControlWhatIf (script:WhatIf @()) -CandidateWhatIf $cand -Sha $script:Sha -ControlSha $script:Ctl -Author a -Ticket t/1 -ResourceGroup rg -Now $script:Now
        $v.changedResources[0].paths | Should -Be @('properties.a.b')
    }
}

Describe 'verdict rules' {
    It 'an unmatched change is unintended and the verdict is STOP' {
        $cand = script:WhatIf @($script:Noise, (script:Change 'Microsoft.Storage/storageAccounts/stg/blobServices/default/containers/surprise' 'Create'))
        $v = script:Verdict $cand @(@{ Resource = '*managementPolicies/default'; Ticket = 't/838' })
        $v.verdict | Should -Be 'STOP'
        $v.unintended | Should -Be @('Microsoft.Storage/storageAccounts/stg/blobServices/default/containers/surprise')
    }

    It 'a delete forces STOP even when it is marked intended' {
        $cand = script:WhatIf @($script:Noise, (script:Change 'Microsoft.Storage/storageAccounts/stg/blobServices/default/containers/old' 'Delete'))
        $v = script:Verdict $cand @(@{ Resource = '*containers/old'; Ticket = 't/9' })
        $v.deletes.Count | Should -Be 1
        $v.verdict | Should -Be 'STOP'
    }

    It 'a Key Vault change forces STOP even when it is marked intended, and keyVaultTouched is true' {
        $cand = script:WhatIf @($script:Noise, (script:Change 'Microsoft.KeyVault/vaults/kv/providers/Microsoft.Authorization/roleAssignments/g' 'Create'))
        $v = script:Verdict $cand @(@{ Resource = '*KeyVault*'; Ticket = 't/9' })
        $v.keyVaultTouched | Should -BeTrue
        $v.keyVaultChanges.Count | Should -Be 1
        $v.verdict | Should -Be 'STOP'
    }

    It 'Intended with a Change filter only matches that change kind' {
        $cand = script:WhatIf @($script:Noise, (script:Change 'Microsoft.Storage/storageAccounts/stg/blobServices/default/containers/n' 'Create'))
        $v = script:Verdict $cand @(@{ Resource = '*containers/n'; Ticket = 't/1'; Change = 'Modify' })
        $v.unintended.Count | Should -Be 1
    }

    It 'counts come from each what-if as a whole' {
        $cand = script:WhatIf @($script:Noise, (script:Change 'Microsoft.KeyVault/vaults/kv' 'NoChange'), (script:Change 'Microsoft.X/y/z' 'Create'))
        $v = script:Verdict $cand @(@{ Resource = '*y/z'; Ticket = 't/1' })
        $v.counts.control.modify | Should -Be 1
        $v.counts.control.noChange | Should -Be 1
        $v.counts.candidate.create | Should -Be 1
    }
}

Describe 'the file holds names and kinds only' {
    It 'no value from before/after and no parameter value appears in the serialised verdict' {
        $cand = script:WhatIf @((script:Change $script:Policy 'Modify' @((script:Delta 'properties.secretish' 'Modify' 'VALUE-BEFORE-123' 'VALUE-AFTER-456'))))
        $json = (script:Verdict $cand @(@{ Resource = '*default'; Ticket = 't/1' })) | ConvertTo-Json -Depth 20
        $json | Should -Not -Match 'VALUE-BEFORE-123'
        $json | Should -Not -Match 'VALUE-AFTER-456'
    }

    It 'generatedAt is UTC ISO 8601 with a Z' {
        (script:Verdict $script:Same).generatedAt | Should -Be '2026-12-01T12:00:00Z'
    }
}

Describe 'the generator against the cmdlet check (t/948 Get-ReleaseVerdictProblem)' {
    BeforeAll {
        $script:Check = Join-Path $script:Root 'scripts' 'AITriad' 'Private' 'TaxEditorRelease'
        foreach ($f in 'Release.Context.ps1', 'Release.Verdict.ps1') { if (Test-Path (Join-Path $script:Check $f)) { . (Join-Path $script:Check $f) } }
        $script:HaveCheck = [bool](Get-Command Get-ReleaseVerdictProblem -ErrorAction SilentlyContinue)
        function script:AsParsed($v) { $v | ConvertTo-Json -Depth 20 | ConvertFrom-Json }
    }

    It 'a PASS from the generator clears the cmdlet check' -Skip:(-not (Test-Path (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Private' 'TaxEditorRelease' 'Release.Verdict.ps1'))) {
        $v = script:AsParsed (script:Verdict $script:Same)
        Get-ReleaseVerdictProblem -Verdict $v -Sha $script:Sha -ProdSha $script:Ctl -Now $script:Now.AddHours(1) | Should -BeNullOrEmpty
    }

    It 'a STOP from the generator is refused by the cmdlet check' -Skip:(-not (Test-Path (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Private' 'TaxEditorRelease' 'Release.Verdict.ps1'))) {
        $cand = script:WhatIf @((script:Change 'Microsoft.X/y/z' 'Create'))
        $v = script:AsParsed (script:Verdict $cand)
        Get-ReleaseVerdictProblem -Verdict $v -Sha $script:Sha -ProdSha $script:Ctl -Now $script:Now | Should -Match 'STOP|not PASS'
    }

    It 'the cmdlet refuses the generator output once prod has moved or after 24 h' -Skip:(-not (Test-Path (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Private' 'TaxEditorRelease' 'Release.Verdict.ps1'))) {
        $v = script:AsParsed (script:Verdict $script:Same)
        Get-ReleaseVerdictProblem -Verdict $v -Sha $script:Sha -ProdSha ('d' * 40) -Now $script:Now | Should -Match 'stale'
        Get-ReleaseVerdictProblem -Verdict $v -Sha $script:Sha -ProdSha $script:Ctl -Now $script:Now.AddHours(25) | Should -Match 'stale'
    }
}

Describe 'the script as run (offline inputs)' {
    BeforeAll {
        $script:Tmp = Join-Path ([IO.Path]::GetTempPath()) "wiv-$([guid]::NewGuid().ToString('N').Substring(0,8))"
        $null = New-Item -ItemType Directory $script:Tmp
        $script:CtlFile = Join-Path $script:Tmp 'ctl.json'; $script:NewFile = Join-Path $script:Tmp 'new.json'
        ($script:Same | ConvertTo-Json -Depth 20) | Set-Content $script:CtlFile
        ($script:Same | ConvertTo-Json -Depth 20) | Set-Content $script:NewFile
    }
    AfterAll { Remove-Item -Recurse -Force $script:Tmp -ErrorAction SilentlyContinue }

    It 'writes the file at -OutPath and the object says PASS' {
        $out = Join-Path $script:Tmp 'out' 'whatif.json'
        $r = & $script:Script -Sha $script:Sha -ControlSha $script:Ctl -Author a -Ticket t/1 -ControlWhatIfPath $script:CtlFile -CandidateWhatIfPath $script:NewFile -OutPath $out
        $r.Verdict | Should -Be 'PASS'
        (Get-Content $out -Raw | ConvertFrom-Json).sha | Should -Be $script:Sha
    }

    It 'refuses an output folder inside a git working tree' {
        $inRepo = Join-Path $script:Root 'tmp-verdict-test' 'whatif.json'
        { & $script:Script -Sha $script:Sha -ControlSha $script:Ctl -Author a -Ticket t/1 -ControlWhatIfPath $script:CtlFile -CandidateWhatIfPath $script:NewFile -OutPath $inRepo } | Should -Throw '*git working tree*'
        Test-Path $inRepo | Should -BeFalse
    }

    It '-WhatIf writes nothing' {
        $out = Join-Path $script:Tmp 'whatif-dry' 'whatif.json'
        & $script:Script -Sha $script:Sha -ControlSha $script:Ctl -Author a -Ticket t/1 -ControlWhatIfPath $script:CtlFile -CandidateWhatIfPath $script:NewFile -OutPath $out -WhatIf | Out-Null
        Test-Path $out | Should -BeFalse
    }

    It 'rejects an abbreviated SHA' {
        { & $script:Script -Sha 'abc123' -Author a -Ticket t/1 } | Should -Throw
    }
}

# ---- TL review of #5782 (t/946#14), V1 to V3 and the path addendum: each rule has a refusing arm and a passing arm ----

Describe 'V1: key vault and deletes come from the candidate what-if, not from the diff' {
    BeforeAll {
        $script:VaultMod = script:Change 'Microsoft.KeyVault/vaults/kv-ait-kvwl3nywge4iw' 'Modify' @((script:Delta 'properties.networkAcls.defaultAction' 'Modify' 'Allow' 'Deny'))
        $script:ProdRaId = 'Microsoft.KeyVault/vaults/kv-ait-kvwl3nywge4iw/providers/Microsoft.Authorization/roleAssignments/40e8d966-967e-5d09-9cc6-2ab393950845'
        $script:G1 = '11111111-1111-1111-1111-111111111111'; $script:G2 = '22222222-2222-2222-2222-222222222222'
        $script:RefProd = "[reference('/subscriptions/00000000-0000-0000-0000-000000000001/resourceGroups/ai-triad/providers/Microsoft.App/containerApps/taxonomy-editor', '2025-01-01', 'full').identity.principalId]"
        $script:RefStaging = "[reference('/subscriptions/00000000-0000-0000-0000-000000000001/resourceGroups/ai-triad/providers/Microsoft.App/containerApps/taxonomy-editor-staging', '2025-01-01', 'full').identity.principalId]"
        function script:RaChange($Id, $Before, $After, $Type = 'Modify') { script:Change $Id $Type @((script:Delta 'properties.principalId' 'Modify' $Before $After), (script:Delta 'properties.principalType' 'NoEffect' $null 'ServicePrincipal')) }
        $script:Artifact = script:RaChange $script:ProdRaId $script:G1 $script:RefProd
    }

    It 'refuses: a vault Modify that shows in BOTH runs (drift) is still a vault change, so STOP' {
        $both = script:WhatIf @($script:Noise, $script:VaultMod)
        $v = New-WhatIfVerdict -ControlWhatIf $both -CandidateWhatIf $both -Sha $script:Sha -ControlSha $script:Ctl -Author a -Ticket t/1 -ResourceGroup rg -Now $script:Now
        $v.changedResources.Count | Should -Be 0   # the diff alone would have said nothing
        $v.keyVaultTouched | Should -BeTrue
        $v.keyVaultChanges.Count | Should -Be 1
        $v.verdict | Should -Be 'STOP'
    }

    It 'passes: the principalId/principalType role-assignment artifact on both runs is reported but not counted' {
        $both = script:WhatIf @($script:Noise, $script:Artifact)
        $v = New-WhatIfVerdict -ControlWhatIf $both -CandidateWhatIf $both -Sha $script:Sha -ControlSha $script:Ctl -Author a -Ticket t/1 -ResourceGroup ai-triad -Now $script:Now
        $v.keyVaultTouched | Should -BeFalse
        $v.keyVaultBaselineArtifacts.Count | Should -Be 1
        $v.verdict | Should -Be 'PASS'
    }

    It 'refuses: a role assignment on the vault with any OTHER leaf is a vault change, even on both runs' {
        $odd = script:Change 'Microsoft.KeyVault/vaults/kv/providers/Microsoft.Authorization/roleAssignments/g' 'Modify' @((script:Delta 'properties.roleDefinitionId' 'Modify' 'r1' 'r2'))
        $both = script:WhatIf @($odd)
        $v = New-WhatIfVerdict -ControlWhatIf $both -CandidateWhatIf $both -Sha $script:Sha -ControlSha $script:Ctl -Author a -Ticket t/1 -ResourceGroup rg -Now $script:Now
        $v.keyVaultTouched | Should -BeTrue
        $v.verdict | Should -Be 'STOP'
    }

    It 'exemption arm 1 (passes): the exact artifact: prod vault assignment, principalId before=GUID after=reference to the PROD app, principalType NoEffect' {
        Test-KeyVaultBaselineArtifact -Id (ConvertTo-WhatIfLeafMap (script:WhatIf @($script:Artifact))).Keys[0] -Entry (ConvertTo-WhatIfLeafMap (script:WhatIf @($script:Artifact))).Values[0] | Should -BeTrue
    }

    It 'exemption arm 2 (passes): principalId whose after equals its before is not a swap' {
        $c = script:RaChange $script:ProdRaId $script:G1 $script:G1
        $m = ConvertTo-WhatIfLeafMap (script:WhatIf @($c))
        Test-KeyVaultBaselineArtifact -Id @($m.Keys)[0] -Entry @($m.Values)[0] | Should -BeTrue
    }

    It 'exemption arm 3 (REFUSES): principalId changing to a different concrete GUID is a principal swap, so STOP' {
        $swap = script:RaChange $script:ProdRaId $script:G1 $script:G2
        $both = script:WhatIf @($script:Noise, $swap)
        $v = New-WhatIfVerdict -ControlWhatIf $both -CandidateWhatIf $both -Sha $script:Sha -ControlSha $script:Ctl -Author a -Ticket t/1 -ResourceGroup rg -Now $script:Now
        $v.keyVaultTouched | Should -BeTrue
        $v.keyVaultBaselineArtifacts.Count | Should -Be 0
        $v.verdict | Should -Be 'STOP'
    }

    It 'exemption arm 4b (REFUSES, t/974): a same-named app in ANOTHER resource group is not the artifact' {
        $other = $script:RefProd -replace 'resourceGroups/ai-triad/', 'resourceGroups/someone-else/'
        $other | Should -Not -Be $script:RefProd
        $c = script:RaChange $script:ProdRaId $script:G1 $other
        $m = ConvertTo-WhatIfLeafMap (script:WhatIf @($c))
        Test-KeyVaultBaselineArtifact -Id @($m.Keys)[0] -Entry @($m.Values)[0] | Should -BeFalse
        Test-KeyVaultBaselineArtifact -Id @($m.Keys)[0] -Entry @($m.Values)[0] -ResourceGroup 'someone-else' | Should -BeTrue
    }

    It 'exemption arm 4 (REFUSES): an unresolved reference to the STAGING app (or any other app) is not the artifact' {
        $c = script:RaChange $script:ProdRaId $script:G1 $script:RefStaging
        $m = ConvertTo-WhatIfLeafMap (script:WhatIf @($c))
        Test-KeyVaultBaselineArtifact -Id @($m.Keys)[0] -Entry @($m.Values)[0] | Should -BeFalse
    }

    It 'exemption arm 5 (REFUSES): the same shape under the STAGING vault, or as Create or Delete, or with a third leaf, is not the artifact' {
        $stg = script:RaChange 'Microsoft.KeyVault/vaults/kv-ait-stg-kvwl3nywge4iw/providers/Microsoft.Authorization/roleAssignments/40e8d966-967e-5d09-9cc6-2ab393950845' $script:G1 $script:RefProd
        $m = ConvertTo-WhatIfLeafMap (script:WhatIf @($stg)); Test-KeyVaultBaselineArtifact -Id @($m.Keys)[0] -Entry @($m.Values)[0] | Should -BeFalse
        $cr = script:RaChange $script:ProdRaId $script:G1 $script:RefProd 'Create'
        $m = ConvertTo-WhatIfLeafMap (script:WhatIf @($cr)); Test-KeyVaultBaselineArtifact -Id @($m.Keys)[0] -Entry @($m.Values)[0] | Should -BeFalse
        $three = script:Change $script:ProdRaId 'Modify' @((script:Delta 'properties.principalId' 'Modify' $script:G1 $script:RefProd), (script:Delta 'properties.principalType' 'NoEffect' $null 'ServicePrincipal'), (script:Delta 'properties.roleDefinitionId' 'Modify' 'r1' 'r2'))
        $m = ConvertTo-WhatIfLeafMap (script:WhatIf @($three)); Test-KeyVaultBaselineArtifact -Id @($m.Keys)[0] -Entry @($m.Values)[0] | Should -BeFalse
        $wrongKind = script:Change $script:ProdRaId 'Modify' @((script:Delta 'properties.principalId' 'Create' $null $script:RefProd), (script:Delta 'properties.principalType' 'NoEffect' $null 'ServicePrincipal'))
        $m = ConvertTo-WhatIfLeafMap (script:WhatIf @($wrongKind)); Test-KeyVaultBaselineArtifact -Id @($m.Keys)[0] -Entry @($m.Values)[0] | Should -BeFalse
    }

    It 'the real shape from the Deploy F what-if (before GUID, after the reference expression) is exempt, and nothing from it reaches the verdict file as a value' {
        $both = script:WhatIf @($script:Noise, $script:Artifact)
        $v = New-WhatIfVerdict -ControlWhatIf $both -CandidateWhatIf $both -Sha $script:Sha -ControlSha $script:Ctl -Author a -Ticket t/1 -ResourceGroup ai-triad -Now $script:Now
        $v.verdict | Should -Be 'PASS'
        $json = $v | ConvertTo-Json -Depth 20
        $json | Should -Not -Match '11111111-1111-1111-1111-111111111111'
        $json | Should -Not -Match ([regex]::Escape('[reference('))
    }

    It 'refuses: a resource Delete present in both runs is still a delete, so STOP' {
        $del = script:Change 'Microsoft.Storage/storageAccounts/stg/blobServices/default/containers/gone' 'Delete'
        $both = script:WhatIf @($script:Noise, $del)
        $v = New-WhatIfVerdict -ControlWhatIf $both -CandidateWhatIf $both -Sha $script:Sha -ControlSha $script:Ctl -Author a -Ticket t/1 -ResourceGroup rg -Now $script:Now
        $v.deletes.Count | Should -Be 1
        $v.verdict | Should -Be 'STOP'
    }

    It 'passes: no resource-level Delete and no vault change gives empty lists' {
        $v = script:Verdict $script:Same
        $v.deletes.Count | Should -Be 0
        $v.keyVaultChanges.Count | Should -Be 0
        $v.verdict | Should -Be 'PASS'
    }
}

Describe 'V2: mode, input hashes and a bare wildcard in -Intended' {
    It 'records mode live by default and offline when told, with the input hashes' {
        (script:Verdict $script:Same).mode | Should -Be 'live'
        $v = New-WhatIfVerdict -ControlWhatIf $script:Same -CandidateWhatIf $script:Same -Sha $script:Sha -ControlSha $script:Ctl -Author a -Ticket t/1 -ResourceGroup rg -Now $script:Now -Mode offline
        $v.mode | Should -Be 'offline'
        $v.inputs.controlWhatIfSha256 | Should -Match '^[0-9a-f]{64}$'
        $v.inputs.candidateWhatIfSha256 | Should -Match '^[0-9a-f]{64}$'
    }

    It 'the input hash follows the input: same what-if same hash, a different what-if a different hash' {
        $other = script:WhatIf @($script:Noise, (script:Change 'Microsoft.X/y/z' 'Create'))
        (Get-WhatIfInputHash $script:Same) | Should -Be (Get-WhatIfInputHash $script:Same)
        (Get-WhatIfInputHash $script:Same) | Should -Not -Be (Get-WhatIfInputHash $other)
    }

    It 'refuses a bare * (and ?*, and an empty Resource) in -Intended' {
        foreach ($bad in '*', '**', '?*', '') {
            { script:Verdict $script:Same @(@{ Resource = $bad; Ticket = 't/1' }) } | Should -Throw '*matches every resource*'
        }
    }

    It 'refuses an -Intended entry without a Ticket' {
        { script:Verdict $script:Same @(@{ Resource = '*managementPolicies/default' }) } | Should -Throw '*no Ticket*'
    }

    It 'accepts a wildcard around a literal part' {
        { script:Verdict $script:Same @(@{ Resource = '*managementPolicies/default'; Ticket = 't/1' }) } | Should -Not -Throw
    }
}

Describe 'V3: exit codes are checked and stderr is surfaced' {
    It 'Resolve-WiControlSha: a 40-hex buildSha is used as it is, with no git call' {
        Mock Invoke-WiNative { throw 'git must not be called' }
        Resolve-WiControlSha -BuildSha ('a' * 40) -Root . | Should -Be ('a' * 40)
    }

    It 'Resolve-WiControlSha: an abbreviation is resolved through git, and a failing git is refused with its stderr' {
        Mock Invoke-WiNative { [pscustomobject]@{ Code = 0; StdOut = ('b' * 40); StdErr = '' } }
        Resolve-WiControlSha -BuildSha 'bbbbbbb' -Root . | Should -Be ('b' * 40)
        Mock Invoke-WiNative { [pscustomobject]@{ Code = 128; StdOut = ''; StdErr = 'fatal: Needed a single revision' } }
        { Resolve-WiControlSha -BuildSha 'bbbbbbb' -Root . } | Should -Throw '*exited 128*Needed a single revision*'
    }

    It 'Resolve-WiControlSha: a buildSha that is not a commit id (empty, text, too long) is refused before git' {
        Mock Invoke-WiNative { throw 'git must not be called' }
        foreach ($bad in '', 'unknown', 'not-a-sha', ('a' * 41)) {
            { Resolve-WiControlSha -BuildSha $bad -Root . } | Should -Throw '*not a commit id*'
        }
    }

    It 'Get-WiProdRevision: returns the revision on success; a failing az (or an empty answer) is refused with its stderr' {
        Mock Invoke-WiNative { [pscustomobject]@{ Code = 0; StdOut = "taxonomy-editor--deploy-x-1`n"; StdErr = '' } }
        Get-WiProdRevision -ResourceGroup rg | Should -Be 'taxonomy-editor--deploy-x-1'
        Mock Invoke-WiNative { [pscustomobject]@{ Code = 1; StdOut = ''; StdErr = 'ERROR: Please run az login' } }
        { Get-WiProdRevision -ResourceGroup rg } | Should -Throw '*exited 1*az login*'
        Mock Invoke-WiNative { [pscustomobject]@{ Code = 0; StdOut = ''; StdErr = '' } }
        { Get-WiProdRevision -ResourceGroup rg } | Should -Throw '*az containerapp show*'
    }

    It 'New-WiWorktree: succeeds on exit 0; a failing git worktree add stops with its stderr' {
        Mock Invoke-WiNative { [pscustomobject]@{ Code = 0; StdOut = ''; StdErr = '' } }
        { New-WiWorktree -Root . -Path x -Commit ('a' * 40) } | Should -Not -Throw
        Mock Invoke-WiNative { [pscustomobject]@{ Code = 128; StdOut = ''; StdErr = "fatal: 'x' already exists" } }
        { New-WiWorktree -Root . -Path x -Commit ('a' * 40) } | Should -Throw "*exited 128*already exists*"
    }

    It 'Test-InsideGitTree: 0 is inside, 128 not-a-repository is outside, and any other failure is an error, not outside' {
        Mock Invoke-WiNative { [pscustomobject]@{ Code = 0; StdOut = 'C:/r'; StdErr = '' } }
        Test-InsideGitTree -Path (Join-Path $TestDrive 'a.json') | Should -BeTrue
        Mock Invoke-WiNative { [pscustomobject]@{ Code = 128; StdOut = ''; StdErr = 'fatal: not a git repository' } }
        Test-InsideGitTree -Path (Join-Path $TestDrive 'a.json') | Should -BeFalse
        Mock Invoke-WiNative { [pscustomobject]@{ Code = 128; StdOut = ''; StdErr = 'fatal: detected dubious ownership' } }
        { Test-InsideGitTree -Path (Join-Path $TestDrive 'a.json') } | Should -Throw '*dubious ownership*'
        Mock Invoke-WiNative { [pscustomobject]@{ Code = 127; StdOut = ''; StdErr = 'git: command not found' } }
        { Test-InsideGitTree -Path (Join-Path $TestDrive 'a.json') } | Should -Throw '*exited 127*'
    }

    It 'Invoke-WiNative returns the real exit code and keeps stderr apart from stdout' {
        $r = Invoke-WiNative -Exe pwsh -Arguments @('-NoProfile', '-Command', "[Console]::Error.WriteLine('e1'); Write-Output 'o1'; exit 3")
        $r.Code | Should -Be 3
        $r.StdOut | Should -Be 'o1'
        $r.StdErr | Should -Be 'e1'
    }
}

Describe 'relative paths are resolved against the PowerShell location (TL addendum, #5782)' {
    BeforeAll {
        $script:T2 = Join-Path ([IO.Path]::GetTempPath()) "wiv-rel-$([guid]::NewGuid().ToString('N').Substring(0,8))"
        $null = New-Item -ItemType Directory $script:T2
        $script:C2 = Join-Path $script:T2 'c.json'; $script:N2 = Join-Path $script:T2 'n.json'
        ($script:Same | ConvertTo-Json -Depth 20) | Set-Content $script:C2; ($script:Same | ConvertTo-Json -Depth 20) | Set-Content $script:N2
        $script:SavedCwd = [Environment]::CurrentDirectory
    }
    AfterAll { [Environment]::CurrentDirectory = $script:SavedCwd; Remove-Item -Recurse -Force $script:T2 -ErrorAction SilentlyContinue }

    It 'refuses a relative -OutPath that lands inside the repo when the PowerShell location is the repo, even if the process directory is elsewhere' {
        [Environment]::CurrentDirectory = $script:T2          # the process directory is OUTSIDE the repo
        Push-Location $script:Root                            # the PowerShell location is INSIDE it
        try {
            { & $script:Script -Sha $script:Sha -ControlSha $script:Ctl -Author a -Ticket t/1 -ControlWhatIfPath $script:C2 -CandidateWhatIfPath $script:N2 -OutPath 'tmp-rel-verdict/whatif.json' } | Should -Throw '*git working tree*'
        } finally { Pop-Location; [Environment]::CurrentDirectory = $script:SavedCwd }
        Test-Path (Join-Path $script:Root 'tmp-rel-verdict') | Should -BeFalse
    }

    It 'writes a relative -OutPath under the PowerShell location when that is outside every repo, even if the process directory is the repo' {
        [Environment]::CurrentDirectory = $script:Root        # the process directory is INSIDE the repo
        Push-Location $script:T2                              # the PowerShell location is OUTSIDE it
        try {
            $r = & $script:Script -Sha $script:Sha -ControlSha $script:Ctl -Author a -Ticket t/1 -ControlWhatIfPath $script:C2 -CandidateWhatIfPath $script:N2 -OutPath 'rel-out/whatif.json'
        } finally { Pop-Location; [Environment]::CurrentDirectory = $script:SavedCwd }
        $r.Verdict | Should -Be 'PASS'
        Test-Path (Join-Path $script:T2 'rel-out' 'whatif.json') | Should -BeTrue
        (Get-Content (Join-Path $script:T2 'rel-out' 'whatif.json') -Raw | ConvertFrom-Json).mode | Should -Be 'offline'
    }
}

Describe 't/2209: a control run can take its own parameters file' {
    It 'declares -ControlParamsFile, and the control run uses it while the candidate keeps -ParamsFile' {
        $cmd = Get-Command $script:Script
        $cmd.Parameters.ContainsKey('ControlParamsFile') | Should -BeTrue
        $text = Get-Content -LiteralPath $script:Script -Raw
        $text | Should -Match "Invoke-OneWhatIf -Commit \`$ControlSha -Tag 'ctl' -Params \`$\(if \(\`$ControlParamsFile\) \{ \`$ControlParamsFile \} else \{ \`$ParamsFile \}\)"
        $text | Should -Match "Invoke-OneWhatIf -Commit \`$Sha -Tag 'new' -Params \`$ParamsFile"
    }

    It 'pins the inner az argument: each run passes its own file, resolved from -Params, never a script-level name' {
        $text = Get-Content -LiteralPath $script:Script -Raw
        $text | Should -Match ([regex]::Escape("'-p', `"@`$Params`", '--no-pretty-print'"))
        $text | Should -Not -Match ([regex]::Escape("'-p', `"@`$ParamsFile`""))
        $text | Should -Not -Match ([regex]::Escape("'-p', `"@`$ControlParamsFile`""))
    }

    It 'records controlParamsFileSha256 in the verdict inputs: the hash when given, null when not' {
        $h = ('ab' * 32)
        $v = New-WhatIfVerdict -ControlWhatIf $script:Same -CandidateWhatIf $script:Same -Sha $script:Sha -ControlSha $script:Ctl -Author a -Ticket t/1 -ResourceGroup rg -Now $script:Now -ParamsFileSha256 ('cd' * 32) -ControlParamsFileSha256 $h
        $v.inputs.controlParamsFileSha256 | Should -Be $h
        $v.inputs.paramsFileSha256 | Should -Be ('cd' * 32)
        $n = New-WhatIfVerdict -ControlWhatIf $script:Same -CandidateWhatIf $script:Same -Sha $script:Sha -ControlSha $script:Ctl -Author a -Ticket t/1 -ResourceGroup rg -Now $script:Now -ParamsFileSha256 ('cd' * 32)
        $n.inputs.controlParamsFileSha256 | Should -BeNullOrEmpty
    }

    It 'the script wires the control hash into the call, and resolves -ControlParamsFile like -ParamsFile' {
        $text = Get-Content -LiteralPath $script:Script -Raw
        $text | Should -Match 'ControlParamsFileSha256 \$ctlParamsSha'
        $text | Should -Match 'GetUnresolvedProviderPathFromPSPath\(\$ControlParamsFile\)'
    }
}

Describe 't/2211: params comparison, validate, and the control hash' {
    BeforeAll {
        $script:P = Join-Path ([IO.Path]::GetTempPath()) "wiv-t2211-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        New-Item -ItemType Directory -Path $script:P | Out-Null
        function script:PFile([string]$Name, [hashtable]$Params) {
            $o = [ordered]@{}; foreach ($k in $Params.Keys | Sort-Object) { $o[$k] = @{ value = $Params[$k] } }
            $f = Join-Path $script:P $Name
            ([ordered]@{ '$schema' = 'x'; parameters = $o } | ConvertTo-Json -Depth 10) | Set-Content -LiteralPath $f -Encoding utf8
            return $f
        }
    }
    AfterAll { Remove-Item -LiteralPath $script:P -Recurse -Force -ErrorAction SilentlyContinue }

    It 'a control file that only omits the added parameter compares clean and names the omitted key' {
        $cand = script:PFile 'c1.json' @{ a = 'x'; b = 2; newParam = 'secret-ish' }
        $ctl = script:PFile 'k1.json' @{ a = 'x'; b = 2 }
        $r = Compare-WiParamsFiles -ControlFile $ctl -CandidateFile $cand
        $r.differingKeys.Count | Should -Be 0
        $r.onlyInControl.Count | Should -Be 0
        $r.omittedFromControl | Should -Be @('newParam')
        $r.sharedKeys | Should -Be 2
    }

    It 'reports a shared key with a different value, and a key only the control names, and never returns a value' {
        $cand = script:PFile 'c2.json' @{ a = 'x'; b = 2 }
        $ctl = script:PFile 'k2.json' @{ a = 'DIFFERENT-VALUE'; b = 2; extra = 1 }
        $r = Compare-WiParamsFiles -ControlFile $ctl -CandidateFile $cand
        $r.differingKeys | Should -Be @('a')
        $r.onlyInControl | Should -Be @('extra')
        ($r | ConvertTo-Json -Depth 5) | Should -Not -Match 'DIFFERENT-VALUE'
    }

    It 'a failed validate forces STOP, a passed one keeps PASS, and the result is recorded' {
        $same = script:WhatIf @($script:Noise)
        $bad = New-WhatIfVerdict -ControlWhatIf $same -CandidateWhatIf $same -Sha $script:Sha -ControlSha $script:Ctl -Author a -Ticket t/1 -ResourceGroup rg -Now $script:Now `
            -Validate ([ordered]@{ ran = $true; ok = $false; exitCode = 1; error = 'defined multiple times' })
        $bad.verdict | Should -Be 'STOP'
        $bad.validate.ok | Should -BeFalse
        $good = New-WhatIfVerdict -ControlWhatIf $same -CandidateWhatIf $same -Sha $script:Sha -ControlSha $script:Ctl -Author a -Ticket t/1 -ResourceGroup rg -Now $script:Now `
            -Validate ([ordered]@{ ran = $true; ok = $true; exitCode = 0; error = $null })
        $good.verdict | Should -Be 'PASS'
        $none = New-WhatIfVerdict -ControlWhatIf $same -CandidateWhatIf $same -Sha $script:Sha -ControlSha $script:Ctl -Author a -Ticket t/1 -ResourceGroup rg -Now $script:Now -Mode offline
        $none.verdict | Should -Be 'PASS'
        $none.validate | Should -BeNullOrEmpty
    }

    It 'the script validates the CANDIDATE only, refuses a differing control file, and hashes the control file (not -ParamsFile) for controlParamsFileSha256' {
        $text = Get-Content -LiteralPath $script:Script -Raw
        $text | Should -Match "Invoke-OneWhatIf -Commit \`$Sha -Tag 'new' -Params \`$ParamsFile -Validate"
        $text | Should -Not -Match "Invoke-OneWhatIf -Commit \`$ControlSha[^\r\n]*-Validate"
        $text | Should -Match ([regex]::Escape('$ctlParamsSha = if ($ControlParamsFile) { (Get-FileHash -LiteralPath $ControlParamsFile -Algorithm SHA256)'))
        $text | Should -Match 'differingKeys\.Count -gt 0 -or \$paramsComparison\.onlyInControl\.Count -gt 0'
        $text | Should -Match ([regex]::Escape("'deployment', 'group', 'validate'"))
        $text | Should -Match ([regex]::Escape('-not $script:ValidateResult -or -not $script:ValidateResult.ran'))
    }
}
