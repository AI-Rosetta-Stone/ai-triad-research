# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/887 (SO on #5702, p/136#175): prod's POLL_COORDINATION_CONTAINER is the literal 'poll-coordination', and the prod storage
# account has no such container and no grant. At 1 replica the poll lease is not armed, so that is fine. Above 1 the lease
# would arm against a missing container. This guard fails when prod's maxReplicas is above 1 unless main.bicep declares
# (a) an unconditional container under blobService named exactly baseEnv's POLL_COORDINATION_CONTAINER value, and
# (b) an unconditional Storage Blob Data Contributor roleAssignment scoped to that container for the PROD app's identity.
#
# Static parse, not a template expression: prod maxReplicas must stay a literal because Test-OvershootBoundGate.ps1 and
# Test-InMemoryJobStoreScaleGuard.ps1 regex-parse it. The prod regex below is the overshoot gate's own.

BeforeAll {
    function Get-ProdReplicaLeaseGuardProblems {
        param([Parameter(Mandatory)][string]$Bicep)

        $prodMatch = [regex]::Match($Bicep, 'maxReplicas capped at \d+[\s\S]*?maxReplicas:\s*(\d+)')
        if (-not $prodMatch.Success) {
            throw "Prod replica lease guard (t/887): could not parse prod maxReplicas (the 'maxReplicas capped at' comment and the literal maxReplicas line must be intact). Failing closed."
        }
        $prodMax = [int]$prodMatch.Groups[1].Value
        if ($prodMax -le 1) { return @() }

        $problems = [System.Collections.Generic.List[string]]::new()

        if ($Bicep -notmatch "(?s)var baseEnv\s*=\s*\[(.*?)\n\]") {
            $problems.Add("prod maxReplicas is $prodMax but var baseEnv was not found, so the prod POLL_COORDINATION_CONTAINER name is unknown")
            return $problems.ToArray()
        }
        $envMatch = [regex]::Match($Matches[1], "\{ name: 'POLL_COORDINATION_CONTAINER', value: '([^']+)' \}")
        if (-not $envMatch.Success) {
            $problems.Add("prod maxReplicas is $prodMax but baseEnv has no literal POLL_COORDINATION_CONTAINER value")
            return $problems.ToArray()
        }
        $containerName = $envMatch.Groups[1].Value

        # Unconditional only ('= {', not '= if (...) {'): a conditional container could be switched off while replicas stay above 1.
        $containerPattern = "(?s)(?m:^)resource (\w+) 'Microsoft\.Storage/storageAccounts/blobServices/containers@[^']+' = \{\s*parent: blobService\s*name: '" + [regex]::Escape($containerName) + "'"
        $containerMatch = [regex]::Match($Bicep, $containerPattern)
        if (-not $containerMatch.Success) {
            $problems.Add("prod maxReplicas is $prodMax but no unconditional container '$containerName' (prod POLL_COORDINATION_CONTAINER) is declared under blobService")
            return $problems.ToArray()
        }
        $containerSymbol = $containerMatch.Groups[1].Value

        $grantFound = $false
        foreach ($m in [regex]::Matches($Bicep, "(?s)(?m:^)resource \w+ 'Microsoft\.Authorization/roleAssignments@[^']+' = \{(.*?)\n\}")) {
            $body = $m.Groups[1].Value
            if ($body -match "(?m)^\s*scope: $([regex]::Escape($containerSymbol))\s*$" -and
                $body -match 'principalId: containerApp\.identity\.principalId' -and
                $body -match 'blobDataContributorRoleId') {
                $grantFound = $true
                break
            }
        }
        if (-not $grantFound) {
            $problems.Add("prod maxReplicas is $prodMax but no unconditional Blob Data Contributor grant scoped to '$containerSymbol' for containerApp.identity is declared")
        }
        return $problems.ToArray()
    }

    function New-Fixture {
        param([int]$ProdMax, [switch]$WithContainer, [switch]$WithGrant, [switch]$ConditionalContainer, [switch]$StagingPrincipal)
        $containerHead = if ($ConditionalContainer) { '= if (enableProdLease) {' } else { '= {' }
        $principal = if ($StagingPrincipal) { 'containerAppStaging' } else { 'containerApp' }
        $lines = @(
            'var baseEnv = ['
            "  { name: 'POLL_COORDINATION_CONTAINER', value: 'poll-coordination' }"
            ']'
        )
        if ($WithContainer) {
            $lines += @(
                "resource prodPollCoordinationContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' $containerHead"
                '  parent: blobService'
                "  name: 'poll-coordination'"
                '  properties: {'
                "    publicAccess: 'None'"
                '  }'
                '}'
            )
        }
        if ($WithGrant) {
            $lines += @(
                "resource blobRoleAssignmentProdPollCoordination 'Microsoft.Authorization/roleAssignments@2022-04-01' = {"
                '  scope: prodPollCoordinationContainer'
                '  name: guid(prodPollCoordinationContainer.id, containerApp.id, blobDataContributorRoleId)'
                '  properties: {'
                "    principalId: $principal.identity.principalId"
                "    principalType: 'ServicePrincipal'"
                "    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', blobDataContributorRoleId)"
                '  }'
                '}'
            )
        }
        $lines += @(
            'resource containerApp ''Microsoft.App/containerApps@2025-01-01'' = {'
            '  properties: {'
            '      scale: {'
            '        // maxReplicas capped at 1 (fixture).'
            "        maxReplicas: $ProdMax"
            '      }'
            '  }'
            '}'
        )
        $lines -join "`n"
    }
}

Describe 'prod replica lease guard (t/887)' {
    Context 'the real main.bicep' {
        It 'passes (prod maxReplicas is 1 today, so no prod container or grant is required)' {
            $bicep = Get-Content (Join-Path $PSScriptRoot '..' 'deploy' 'azure' 'main.bicep') -Raw
            Get-ProdReplicaLeaseGuardProblems -Bicep $bicep | Should -BeNullOrEmpty
        }
    }

    Context 'fixtures: the passing arm' {
        It 'maxReplicas 1 needs nothing' {
            Get-ProdReplicaLeaseGuardProblems -Bicep (New-Fixture -ProdMax 1) | Should -BeNullOrEmpty
        }
        It 'maxReplicas 2 with the prod container and its container-scoped prod grant passes' {
            Get-ProdReplicaLeaseGuardProblems -Bicep (New-Fixture -ProdMax 2 -WithContainer -WithGrant) | Should -BeNullOrEmpty
        }
    }

    Context 'fixtures: the failing arm' {
        It 'maxReplicas 2 with neither fails and names the missing container' {
            $p = @(Get-ProdReplicaLeaseGuardProblems -Bicep (New-Fixture -ProdMax 2))
            $p | Should -HaveCount 1
            $p[0] | Should -Match "no unconditional container 'poll-coordination'"
        }
        It 'maxReplicas 2 with the container but no grant fails and names the missing grant' {
            $p = @(Get-ProdReplicaLeaseGuardProblems -Bicep (New-Fixture -ProdMax 2 -WithContainer))
            $p | Should -HaveCount 1
            $p[0] | Should -Match "no unconditional Blob Data Contributor grant scoped to 'prodPollCoordinationContainer'"
        }
        It 'a conditional container does not count' {
            Get-ProdReplicaLeaseGuardProblems -Bicep (New-Fixture -ProdMax 2 -WithContainer -WithGrant -ConditionalContainer) | Should -HaveCount 1
        }
        It "a grant for staging's identity does not count for prod" {
            Get-ProdReplicaLeaseGuardProblems -Bicep (New-Fixture -ProdMax 2 -WithContainer -WithGrant -StagingPrincipal) | Should -HaveCount 1
        }
        It 'an unparseable prod maxReplicas fails closed' {
            { Get-ProdReplicaLeaseGuardProblems -Bicep 'var baseEnv = [`n]' } | Should -Throw '*Failing closed*'
        }
    }
}
