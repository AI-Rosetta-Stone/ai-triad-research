# t/2963: the deploy identity's expected-roles manifest against what main.bicep declares for it, judged by the real drift predicate, so a grant added to,
# removed from or changed in the template cannot leave the manifest stale silently. Each value is RESOLVED from the template (role id, container name, the
# container's parents, the account's name); a shape the resolver does not know throws, and so does any change to a grant's `if` condition.
# ASSUMED, not proved here: the deployment passes a non-empty deployIdentityObjectId and does not override uniqueSuffix, so the account is the one
# deployment-facts.md records. Invoke-Pester ./tests/DeployIdentityRbacManifest.Tests.ps1

BeforeAll {
    $root = Join-Path $PSScriptRoot '..'
    . (Join-Path $root 'operations' 'devops' 'DeployIdentityRbacDriftVerdict.ps1')
    $script:Manifest = Get-Content -Raw (Join-Path $root 'operations' 'devops' 'deploy-identity-rbac-manifest.json') | ConvertFrom-Json
    $script:Bicep = (Get-Content -Raw (Join-Path $root 'deploy' 'azure' 'main.bicep')) -replace "`r`n", "`n"
    # uniqueString(resourceGroup().id) cannot be computed here: the deployed account's name is the one the deployment facts record.
    $facts = Get-Content -Raw (Join-Path $root 'deploy' 'azure' 'runbooks' 'deployment-facts.md')
    if ($facts -notmatch '\| Storage Account / File Share \| `(staitriad[a-z0-9]{13})`') { throw 'deployment-facts.md no longer records the storage account name' }
    $script:Account = $Matches[1]
    $script:Rg = '/subscriptions/s/resourceGroups/ai-triad'
    # The two resource-group roles are made out of band, so the template cannot name them.
    $script:OutOfBand = 'Contributor', 'User Access Administrator' | ForEach-Object { [pscustomobject]@{ roleDefinitionName = $_; scope = $script:Rg } }

    function Get-Block([string]$Text, [string]$Symbol, [string]$Type) {
        # A conditional container or parent is not resolved: the header must be unconditional.
        $m = [regex]::Match($Text, "(?ms)^resource $Symbol '$([regex]::Escape($Type))@[^']+' = \{\n.*?^\}")
        if (-not $m.Success) { throw "unresolved: '$Symbol' is not a declared $Type" }
        $m.Value
    }
    function Get-Property([string]$Block, [string]$Name) {
        $all = [regex]::Matches($Block, "(?m)^\s{2,4}$($Name):\s*(.+?)\s*$")
        if ($all.Count -ne 1) { throw "unresolved: expected one '$Name' in: $(($Block -split "`n")[0])" }
        $all[0].Groups[1].Value
    }
    function Get-DeclaredGrant([string]$Bicep) {
        if ($Bicep -match '(?m)^\s*/\*') { throw 'unresolved: a block comment could hide a declaration' }
        $code = ($Bicep -split "`n" | Where-Object { $_ -notmatch '^\s*//' }) -join "`n"
        $grants = @(foreach ($m in [regex]::Matches($code, "(?ms)^resource (\w+) 'Microsoft\.Authorization/roleAssignments@[^\n]*\{\n.*?^\}")) {
                $block = $m.Value
                if ($block -notmatch 'deployIdentityObjectId') { continue }
                if (($block -split "`n")[0] -notmatch "= if \(!empty\(deployIdentityObjectId\)\) \{\s*$") { throw "unresolved: the condition of $($m.Groups[1].Value)" }
                if ((Get-Property $block 'principalId') -ne 'deployIdentityObjectId') { throw "unresolved: $($m.Groups[1].Value) uses the deploy identity other than as its principal" }
                if ((Get-Property $block 'roleDefinitionId') -notmatch "^subscriptionResourceId\('Microsoft\.Authorization/roleDefinitions', (\w+)\)$") { throw "unresolved: the role of $($m.Groups[1].Value)" }
                $var = $Matches[1]
                if ($code -notmatch "(?m)^var $var = '([0-9a-f-]{36})'") { throw "unresolved: role variable $var is not a literal id" }
                $roleId = $Matches[1]
                # The one built-in role these grants are meant to be. Any other id is a different permission.
                if ($roleId -ne '2a2b9908-6ea1-4ae2-8e65-a410df84e7d1') { throw "unresolved: role id $roleId is not Storage Blob Data Reader" }
                $container = Get-Block $code (Get-Property $block 'scope') 'Microsoft.Storage/storageAccounts/blobServices/containers'
                if ((Get-Property $container 'name') -notmatch "^'([a-z0-9-]+)'$") { throw "unresolved: a container name in $($m.Groups[1].Value)" }
                $name = $Matches[1]
                $service = Get-Block $code (Get-Property $container 'parent') 'Microsoft.Storage/storageAccounts/blobServices'
                if ((Get-Property $service 'name') -ne "'default'") { throw 'unresolved: the blob service is not default' }
                $account = Get-Block $code (Get-Property $service 'parent') 'Microsoft.Storage/storageAccounts'
                if ((Get-Property $account 'name') -ne "'staitriad`${uniqueSuffix}'") { throw "unresolved: storage account name $(Get-Property $account 'name') is not the recorded account" }
                if ($code -notmatch '(?m)^param uniqueSuffix string = uniqueString\(resourceGroup\(\)\.id\)\s*$') { throw 'unresolved: uniqueSuffix no longer derives from the resource group' }
                [pscustomobject]@{ Container = $name; roleDefinitionName = 'Storage Blob Data Reader'; scope = "$($script:Rg)/providers/Microsoft.Storage/storageAccounts/$($script:Account)/blobServices/default/containers/$name" }
            })
        # Every use of the identity must be one of those blocks (its condition, name and principal) or its own declaration: a module pass-through or an alias is not read.
        $uses = [regex]::Matches($code, '\bdeployIdentityObjectId\b').Count
        if ($uses -ne 1 + 3 * $grants.Count) { throw "unresolved: deployIdentityObjectId is used $uses times, not the $(1 + 3 * $grants.Count) these $($grants.Count) grants account for" }
        $grants
    }
    function Get-Violation([string]$Bicep, [object[]]$Extra = @()) {
        $live = @($script:OutOfBand) + @(Get-DeclaredGrant $Bicep) + $Extra
        @((Get-DeployIdentityRbacDriftVerdict -Expected $script:Manifest.expectedAssignments -Live $live -RgScope $script:Rg).Violations)
    }
    # A mutation that changes nothing would make a negative test pass for the wrong reason.
    function Edit-Bicep([string]$Old, [string]$New) {
        $i = $script:Bicep.IndexOf($Old)
        if ($i -lt 0) { throw "mutation target not found: $Old" }
        $script:Bicep.Substring(0, $i) + $New + $script:Bicep.Substring($i + $Old.Length)
    }
}

Describe 'deploy identity RBAC manifest' {
    It 'matches the ten grants the template declares plus the two resource-group roles: nothing missing, nothing extra' {
        @(Get-DeclaredGrant $script:Bicep).Count | Should -Be 10
        Get-Violation $script:Bicep | ForEach-Object { "$($_.Kind): $($_.Role) @ $($_.Scope)" } | Should -BeNullOrEmpty
    }

    It 'lists no published container and no wildcard' {
        foreach ($e in $script:Manifest.expectedAssignments) {
            $e.roleScopeSuffix | Should -Not -Match 'published|\*'
            if ($e.roleDefinitionName -like 'Storage*') { $e.roleScopeSuffix | Should -Match '/blobServices/default/containers/[a-z0-9-]+$' }
        }
        @((Get-DeclaredGrant $script:Bicep).Container) -match 'published' | Should -BeNullOrEmpty
    }

    It 'reports a live grant on a published container as extra' {
        $rogue = [pscustomobject]@{ roleDefinitionName = 'Storage Blob Data Reader'; scope = "$($script:Rg)/providers/Microsoft.Storage/storageAccounts/$($script:Account)/blobServices/default/containers/topics-published" }
        @(Get-Violation $script:Bicep @($rogue)).Kind | Should -Be @('extra')
    }

    It 'fails when the template <Name>' -ForEach @(
        @{ Name = 'changes the role id'; Old = "'2a2b9908-6ea1-4ae2-8e65-a410df84e7d1'"; New = "'ba92f5b4-2d11-453d-a403-e96b0029c9fe'"; Error = 'is not Storage Blob Data Reader' }
        @{ Name = 'switches a grant off in its condition'; Old = 'if (!empty(deployIdentityObjectId)) {'; New = 'if (false && !empty(deployIdentityObjectId)) {'; Error = 'the condition of blobRoleAssignmentDeployReaderAnalytics' }
        @{ Name = 'makes a container conditional'; Old = "resource analyticsContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {"; New = "resource analyticsContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = if (false) {"; Error = 'is not a declared Microsoft.Storage/storageAccounts/blobServices/containers' }
        @{ Name = 'renames the storage account'; Old = "name: 'staitriad`${uniqueSuffix}'"; New = "name: 'stother`${uniqueSuffix}'"; Error = 'is not the recorded account' }
        @{ Name = 'derives the suffix differently'; Old = 'uniqueString(resourceGroup().id)'; New = "'fixed'"; Error = 'no longer derives' }
        @{ Name = 'moves a container under another parent'; Old = "parent: blobService`n  name: 'analytics'"; New = "parent: storageAccount`n  name: 'analytics'"; Error = "is not a declared Microsoft.Storage/storageAccounts/blobServices" }
        @{ Name = 'passes the identity somewhere the test cannot read'; Old = 'var blobDataReaderRoleId'; New = "var alias = deployIdentityObjectId`nvar blobDataReaderRoleId"; Error = 'is used 32 times' }
    ) {
        $mutated = Edit-Bicep $Old $New
        { Get-Violation $mutated } | Should -Throw "*$Error*"
    }

    It 'reports a renamed container as one missing and one extra' {
        $v = Get-Violation (Edit-Bicep "name: 'brief-exports'" "name: 'brief-exports-v2'")
        @($v.Kind | Sort-Object) | Should -Be @('extra', 'missing')
    }

    It 'reports a removed grant as missing and an added one as extra' {
        $block = [regex]::Match($script:Bicep, "(?ms)^resource blobRoleAssignmentDeployReaderAnalytics .*?^\}\n").Value
        @(Get-Violation (Edit-Bicep $block '')).Kind | Should -Be @('missing')
        $added = $block.Replace('DeployReaderAnalytics ', 'DeployReaderPolls ').Replace('analyticsContainer', 'stagingPollCoordinationContainer')
        @(Get-Violation (Edit-Bicep $block ($block + $added))).Kind | Should -Be @('extra')
    }
}
