# t/2963: the deploy identity's expected-roles manifest against what main.bicep declares for it, judged by the real drift predicate, so a grant added to
# (or removed from) the template cannot leave the manifest stale silently. Invoke-Pester ./tests/DeployIdentityRbacManifest.Tests.ps1

BeforeAll {
    $root = Join-Path $PSScriptRoot '..'
    . (Join-Path $root 'operations' 'devops' 'DeployIdentityRbacDriftVerdict.ps1')
    $script:Manifest = Get-Content -Raw (Join-Path $root 'operations' 'devops' 'deploy-identity-rbac-manifest.json') | ConvertFrom-Json
    $script:Bicep = Get-Content -Raw (Join-Path $root 'deploy' 'azure' 'main.bicep')
    $script:Rg = '/subscriptions/s/resourceGroups/ai-triad'
    $script:Account = 'staitriadkvwl3nywge4iw'   # deploy/azure/runbooks/deployment-facts.md

    # Container symbol -> container name.
    $containers = @{}
    foreach ($m in [regex]::Matches($script:Bicep, "(?ms)^resource (\w+) 'Microsoft\.Storage/storageAccounts/blobServices/containers@[^']+' = \{.*?^  name: '([^']+)'")) { $containers[$m.Groups[1].Value] = $m.Groups[2].Value }
    # Every role assignment whose principal is the deploy identity. Anything this cannot resolve throws: an unread grant must not pass as agreement.
    $script:Declared = foreach ($block in [regex]::Matches($script:Bicep, "(?ms)^resource (\w+) 'Microsoft\.Authorization/roleAssignments@.*?^\}")) {
        if ($block.Value -notmatch 'principalId:\s*deployIdentityObjectId\b') { continue }
        if ($block.Value -notmatch '(?m)^\s*scope:\s*(\w+)\s*$' -or -not $containers.ContainsKey($Matches[1])) { throw "$($block.Groups[1].Value): its scope is not a container this test can resolve; teach the test this shape" }
        $name = $containers[$Matches[1]]
        if ($block.Value -notmatch 'roleDefinitions'',\s*blobDataReaderRoleId\)') { throw "$($block.Groups[1].Value): a role other than Storage Blob Data Reader; teach the test this role" }
        [pscustomobject]@{ Container = $name; roleDefinitionName = 'Storage Blob Data Reader'; scope = "$($script:Rg)/providers/Microsoft.Storage/storageAccounts/$($script:Account)/blobServices/default/containers/$name" }
    }
    # The two resource-group roles are made out of band, so the template cannot name them.
    $script:OutOfBand = 'Contributor', 'User Access Administrator' | ForEach-Object { [pscustomobject]@{ roleDefinitionName = $_; scope = $script:Rg } }
}

Describe 'deploy identity RBAC manifest' {
    It 'reads every grant the template declares for the deploy identity' {
        $count = [regex]::Matches($script:Bicep, 'principalId:\s*deployIdentityObjectId\b').Count
        @($script:Declared).Count | Should -Be $count
        $count | Should -Be 10
    }

    It 'matches the template plus the two resource-group roles exactly: nothing missing, nothing extra' {
        $verdict = Get-DeployIdentityRbacDriftVerdict -Expected $script:Manifest.expectedAssignments -Live (@($script:OutOfBand) + @($script:Declared)) -RgScope $script:Rg
        @($verdict.Violations | ForEach-Object { "$($_.Kind): $($_.Role) @ $($_.Scope)" }) | Should -BeNullOrEmpty
    }

    It 'lists no published container and no wildcard' {
        foreach ($e in $script:Manifest.expectedAssignments) {
            $e.roleScopeSuffix | Should -Not -Match 'published|\*'
            if ($e.roleDefinitionName -like 'Storage*') { $e.roleScopeSuffix | Should -Match '/blobServices/default/containers/[a-z0-9-]+$' }
        }
        @($script:Declared.Container) -match 'published' | Should -BeNullOrEmpty
    }

    It 'still reports a grant on a published container as extra' {
        $rogue = [pscustomobject]@{ roleDefinitionName = 'Storage Blob Data Reader'; scope = "$($script:Rg)/providers/Microsoft.Storage/storageAccounts/$($script:Account)/blobServices/default/containers/topics-published" }
        $verdict = Get-DeployIdentityRbacDriftVerdict -Expected $script:Manifest.expectedAssignments -Live (@($script:OutOfBand) + @($script:Declared) + $rogue) -RgScope $script:Rg
        @($verdict.Violations).Kind | Should -Be @('extra')
    }
}
