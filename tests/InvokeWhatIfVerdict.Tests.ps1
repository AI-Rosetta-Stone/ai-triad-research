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
        [pscustomobject]@{ resourceId = "/subscriptions/s/resourceGroups/ai-triad/providers/$Id"; changeType = $Type; delta = @($Delta) }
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
        $odd = [pscustomobject]@{ resourceId = '/subscriptions/s/resourceGroups/ai-triad/providers/Microsoft.X/y/z'; changeType = 'Modify'; delta = @($null, [pscustomobject]@{ propertyChangeType = 'Array' }) }
        $nul = [pscustomobject]@{ resourceId = '/subscriptions/s/resourceGroups/ai-triad/providers/Microsoft.X/y/n'; changeType = 'Create'; delta = $null }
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
