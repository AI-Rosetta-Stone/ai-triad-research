#Requires -Modules Pester
<#
.SYNOPSIS
    Tests for Get-BicepBaseEnv.ps1 -NamesOnly switch (t/3345).

    Verifies TL condition (3): -NamesOnly must be a superset of the hashtable keys
    AND must cover every name: entry in the fixture bicep (including non-literal keys).
#>

Describe 'Get-BicepBaseEnv -NamesOnly' {
    BeforeAll {
        $scriptRoot  = Split-Path $PSScriptRoot -Parent
        $getEnvScript = Join-Path $scriptRoot 'operations/devops/Get-BicepBaseEnv.ps1'
        $bicepFixture = Join-Path $PSScriptRoot 'fixtures/bicep-env-drift/good-main.bicep'
    }

    It 'Returns all names including non-literal keys (interpolated, resource-ref, param-ref)' {
        $names = & $getEnvScript -BicepPath $bicepFixture -NamesOnly
        # Literal keys
        $names | Should -Contain 'NODE_ENV'
        $names | Should -Contain 'HOME'
        $names | Should -Contain 'WEBSITE_AUTH_ENABLED'
        # Non-literal keys that the standard (hashtable) pass skips
        $names | Should -Contain 'ALLOWED_ORIGINS'       # interpolated value
        $names | Should -Contain 'AZURE_KEYVAULT_URL'    # resource property reference
        $names | Should -Contain 'ADMIN_USERS'           # parameter reference
    }

    It 'Is a superset of the hashtable keys returned by the standard pass' {
        $hashtable = & $getEnvScript -BicepPath $bicepFixture
        $names     = & $getEnvScript -BicepPath $bicepFixture -NamesOnly
        foreach ($key in $hashtable.Keys) {
            $names | Should -Contain $key -Because "-NamesOnly must include every literal key"
        }
    }

    It 'Returns more names than the hashtable (has at least one non-literal key)' {
        $hashtable = & $getEnvScript -BicepPath $bicepFixture
        $names     = & $getEnvScript -BicepPath $bicepFixture -NamesOnly
        $names.Count | Should -BeGreaterThan $hashtable.Count
    }

    It 'Returns a string array (not a hashtable)' {
        $names = & $getEnvScript -BicepPath $bicepFixture -NamesOnly
        $names | Should -BeOfType [string]
    }

    It 'Contains no duplicates' {
        $names  = & $getEnvScript -BicepPath $bicepFixture -NamesOnly
        $unique = $names | Sort-Object -Unique
        $unique.Count | Should -Be $names.Count
    }
}

Describe 'Get-BicepBaseEnv -ForStaging override merge (t/4794 incident regression)' {
    BeforeAll {
        $scriptRoot  = Split-Path $PSScriptRoot -Parent
        $getEnvScript = Join-Path $scriptRoot 'operations/devops/Get-BicepBaseEnv.ps1'
        $bicepFixture = Join-Path $PSScriptRoot 'fixtures/bicep-env-drift/good-main.bicep'
    }

    It 'A literal stagingEnvOverrides entry wins over baseEnv (the already-working shape)' {
        $env = & $getEnvScript -BicepPath $bicepFixture -ForStaging
        $env['NODE_ENV'] | Should -Be 'staging'
    }

    It 'REGRESSION (t/4794): a param-reference stagingEnvOverrides entry resolves to the param''s literal default, winning over baseEnv' {
        # Production shape: stagingEnvOverrides had `{ name: 'AZURE_USER_CONTENT_CONTAINER',
        # value: azureUserContentContainerStaging }` -- a bare param identifier, not a quoted
        # literal. The override was silently skipped, so baseEnv's prod literal ('user-content')
        # survived untouched and staging served prod's blob container for ~15h.
        $env = & $getEnvScript -BicepPath $bicepFixture -ForStaging
        $env['AI_TRIAD_DATA_ROOT'] | Should -Be '/mnt/staging-shared' -Because 'the param-ref override must win, not baseEnv''s prod literal (/mnt/shared)'
    }

    It 'Without -ForStaging, baseEnv''s own literal is returned unmodified (no cross-contamination)' {
        $env = & $getEnvScript -BicepPath $bicepFixture
        $env['AI_TRIAD_DATA_ROOT'] | Should -Be '/mnt/shared'
        $env['NODE_ENV'] | Should -Be 'production'
    }

    # t/77 Option B: the real staging sync always runs with SYNC_GITHUB_APP_ID_STAGING set (deploy-staging.yml).
    It 'Real main.bicep: the three t/4738 container vars resolve to staging-* under -ForStaging (live incident regression)' {
        $realBicep = Join-Path $scriptRoot 'deploy/azure/main.bicep'
        $env:SYNC_GITHUB_APP_ID_STAGING = '5503293'
        try {
            $env = & $getEnvScript -BicepPath $realBicep -ForStaging -StagingLoadTest $false
            $env['AZURE_USER_CONTENT_CONTAINER']  | Should -Be 'staging-user-content'
            $env['AZURE_COMMUNITY_CONTAINER']     | Should -Be 'staging-community'
            $env['AZURE_BRIEF_EXPORTS_CONTAINER'] | Should -Be 'staging-brief-exports'
        } finally { Remove-Item Env:SYNC_GITHUB_APP_ID_STAGING -ErrorAction SilentlyContinue }
    }

    It 'FAIL-CLOSED (t/4794#4, TL): an unresolvable override that would shadow a baseEnv literal THROWS, naming the key' {
        $fixture = Join-Path $PSScriptRoot 'fixtures/bicep-env-drift/unresolvable-override-shadows-literal.bicep'
        { & $getEnvScript -BicepPath $fixture -ForStaging } | Should -Throw '*AI_TRIAD_DATA_ROOT*'
    }

    It 'FAIL-CLOSED: the thrown error names the unresolved expression too, not just the key' {
        $fixture = Join-Path $PSScriptRoot 'fixtures/bicep-env-drift/unresolvable-override-shadows-literal.bicep'
        { & $getEnvScript -BicepPath $fixture -ForStaging } | Should -Throw '*someResource.properties.unresolvableThing*'
    }

    It 'CONTROL: an unresolvable override for a key baseEnv never exposed as a literal does NOT throw (the ALLOWED_ORIGINS shape, t/4794#4 scoping)' {
        $fixture = Join-Path $PSScriptRoot 'fixtures/bicep-env-drift/unresolvable-override-no-baseline-literal.bicep'
        { & $getEnvScript -BicepPath $fixture -ForStaging } | Should -Not -Throw
    }

    It 'Real main.bicep: -ForStaging does not throw (every override in production bicep is resolvable or non-shadowing)' {
        $realBicep = Join-Path $scriptRoot 'deploy/azure/main.bicep'
        $env:SYNC_GITHUB_APP_ID_STAGING = '5503293'
        try { { & $getEnvScript -BicepPath $realBicep -ForStaging -StagingLoadTest $false } | Should -Not -Throw } finally { Remove-Item Env:SYNC_GITHUB_APP_ID_STAGING -ErrorAction SilentlyContinue }
    }
}

Describe 'Get-BicepBaseEnv -NamesOnly against real main.bicep' {
    BeforeAll {
        $scriptRoot   = Split-Path $PSScriptRoot -Parent
        $getEnvScript = Join-Path $scriptRoot 'operations/devops/Get-BicepBaseEnv.ps1'
        $realBicep    = Join-Path $scriptRoot 'deploy/azure/main.bicep'
    }

    It 'Real main.bicep: -NamesOnly is a superset of literal-hashtable keys' {
        $hashtable = & $getEnvScript -BicepPath $realBicep
        $names     = & $getEnvScript -BicepPath $realBicep -NamesOnly
        foreach ($key in $hashtable.Keys) {
            $names | Should -Contain $key -Because "-NamesOnly must cover every literal key in real main.bicep"
        }
    }

    It 'Real main.bicep: -NamesOnly includes known non-literal keys' {
        $names = & $getEnvScript -BicepPath $realBicep -NamesOnly
        $names | Should -Contain 'ALLOWED_ORIGINS'    -Because 'interpolated value in baseEnv'
        $names | Should -Contain 'AZURE_KEYVAULT_URL' -Because 'resource property reference in baseEnv'
        # APPLICATIONINSIGHTS_* — at least one key from the AppInsights block
        $appInsightsKeys = @($names | Where-Object { $_ -like 'APPLICATIONINSIGHTS_*' })
        $appInsightsKeys.Count | Should -BeGreaterThan 0 -Because 'AppInsights resource-ref keys must appear in managed set'
    }
}

Describe 'Get-BicepBaseEnv -NamesOnly -ForStaging: the extras named in stagingContainerEnv (t/1472)' {
    BeforeAll {
        $scriptRoot   = Split-Path $PSScriptRoot -Parent
        $script:GetEnv = Join-Path $scriptRoot 'operations/devops/Get-BicepBaseEnv.ps1'
        $script:Dir = Join-Path ([IO.Path]::GetTempPath()) ('t1472-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $script:Dir | Out-Null
        # A minimal main.bicep: baseEnv, stagingEnvOverrides, stagingBaseEnv, then $Tail (the extras and the concat).
        function script:New-Bicep([string]$Name, [string]$Tail) {
            $head = @'
param freeKey string = ''
param capStaging string = ''
var baseEnv = [
  { name: 'NODE_ENV', value: 'production' }
  { name: 'HOME', value: '/root' }
]
var stagingEnvOverrides = [
  { name: 'HOME', value: '/staging-home' }
  { name: 'STAGING_ONLY', value: 'yes' }
]
var stagingOverriddenKeys = map(stagingEnvOverrides, e => e.name)
var stagingBaseEnv = concat(
  filter(baseEnv, e => !contains(stagingOverriddenKeys, e.name)),
  stagingEnvOverrides
)

'@
            $p = Join-Path $script:Dir $Name
            Set-Content -LiteralPath $p -Value ($head + $Tail)
            $p
        }
    }
    AfterAll { Remove-Item -LiteralPath $script:Dir -Recurse -Force -ErrorAction SilentlyContinue }

    It 'adds the keys of every var the concat names, in both forms, even though both conditionals are EMPTY with these param defaults' {
        $p = New-Bicep 'extras.bicep' @'
// t/654: staging's own key only
var stagingExtraFreeTier = !empty(freeKey) ? [ { name: 'FREE_TIER_GEMINI_KEY', secretRef: 'free-key' } ] : []
// t/813: the cap, set only when a value is passed. // name: 'COMMENTED_OUT' is not an entry
var stagingExtraFreePoolTokensCap = empty(capStaging) ? [] : [ { name: 'FREE_POOL_DAILY_TOKENS_CAP', value: capStaging } ]
var stagingContainerEnv = concat(stagingBaseEnv, stagingExtraFreeTier, stagingExtraFreePoolTokensCap)
'@
        $names = & $script:GetEnv -BicepPath $p -NamesOnly -ForStaging
        $names | Should -Contain 'FREE_TIER_GEMINI_KEY'
        $names | Should -Contain 'FREE_POOL_DAILY_TOKENS_CAP'
        $names | Should -Not -Contain 'COMMENTED_OUT'
        $names | Should -Contain 'NODE_ENV'
        $names | Should -Contain 'STAGING_ONLY'
        @($names | Group-Object | Where-Object Count -gt 1).Count | Should -Be 0 -Because 'no duplicates'
        # Without -ForStaging the extras are not part of the (prod) set.
        (& $script:GetEnv -BicepPath $p -NamesOnly) | Should -Not -Contain 'FREE_TIER_GEMINI_KEY'
    }

    It 'a stagingExtra* var that is NOT named in the concat is not managed (the set follows the concat, not a name pattern)' {
        $p = New-Bicep 'unnamed.bicep' @'
var stagingExtraNotUsed = [ { name: 'NOT_IN_CONCAT', value: 'x' } ]
var stagingContainerEnv = concat(stagingBaseEnv)
'@
        (& $script:GetEnv -BicepPath $p -NamesOnly -ForStaging) | Should -Not -Contain 'NOT_IN_CONCAT'
    }

    It 'FAILS CLOSED when the concat names a var with no declaration: ActionableError, naming the var' {
        $p = New-Bicep 'undeclared.bicep' @'
var stagingContainerEnv = concat(stagingBaseEnv, stagingExtraGhost)
'@
        { & $script:GetEnv -BicepPath $p -NamesOnly -ForStaging } | Should -Throw '*Goal:*stagingExtraGhost*no ?var? declaration found*Resolve:*'
    }

    It 'FAILS CLOSED when the named var is declared but has no parseable name keys (an entry built by a function)' {
        $p = New-Bicep 'unparseable.bicep' @'
var stagingExtraBuilt = buildEntries(freeKey)
var stagingContainerEnv = concat(stagingBaseEnv, stagingExtraBuilt)
'@
        { & $script:GetEnv -BicepPath $p -NamesOnly -ForStaging } | Should -Throw '*stagingExtraBuilt*declared, but it has no name keys*'
        $q = New-Bicep 'commentonly.bicep' @'
var stagingExtraCommented = [] // { name: 'ONLY_IN_A_COMMENT', value: 'x' }
var stagingContainerEnv = concat(stagingBaseEnv, stagingExtraCommented)
'@
        { & $script:GetEnv -BicepPath $q -NamesOnly -ForStaging } | Should -Throw '*stagingExtraCommented*'
    }

    It 'FAILS CLOSED on an argument that is not a plain var name (an inline expression)' {
        $p = New-Bicep 'inline.bicep' @'
var stagingContainerEnv = concat(stagingBaseEnv, [ { name: 'INLINE', value: 'x' } ])
'@
        { & $script:GetEnv -BicepPath $p -NamesOnly -ForStaging } | Should -Throw '*not a plain var name*'
    }

    It 'FAILS CLOSED when the stagingContainerEnv concat line is not found (renamed): ActionableError, not a short set' {
        $p = New-Bicep 'noconcat.bicep' "var unrelated = 1`n"
        { & $script:GetEnv -BicepPath $p -NamesOnly -ForStaging } | Should -Throw '*Goal:*was not found*Resolve:*'
        $q = New-Bicep 'renamed.bicep' @'
var stagingExtraFreeTier = [ { name: 'FREE_TIER_GEMINI_KEY', secretRef: 'k' } ]
var stagingContainerEnvRenamed = concat(stagingBaseEnv, stagingExtraFreeTier)
'@
        { & $script:GetEnv -BicepPath $q -NamesOnly -ForStaging } | Should -Throw '*was not found*'
        # Without -ForStaging nothing changes: the prod set does not read the concat.
        (& $script:GetEnv -BicepPath $q -NamesOnly) | Should -Contain 'NODE_ENV'
    }

    It 'the REAL main.bicep: both staging extras are now in the managed set (they were missing before t/1472, so Sync-StagingEnv would have pruned them)' {
        $real = Join-Path (Split-Path $PSScriptRoot -Parent) 'deploy/azure/main.bicep'
        $names = & $script:GetEnv -BicepPath $real -NamesOnly -ForStaging
        $names | Should -Contain 'FREE_TIER_GEMINI_KEY'
        $names | Should -Contain 'FREE_POOL_DAILY_TOKENS_CAP'
    }
}
