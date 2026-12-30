#Requires -Version 7.0
<#
.SYNOPSIS
    t/3717: staging's MAX_REPLICAS follows stagingLoadTestSize, as maxReplicas does.
#>

BeforeAll {
    $script:Root = Split-Path $PSScriptRoot -Parent
    $script:Parser = Join-Path $script:Root 'operations/devops/Get-BicepBaseEnv.ps1'
    $script:FlagScript = Join-Path $script:Root 'operations/devops/Get-StagingLoadTestFlag.ps1'
    $script:Bicep = Join-Path $script:Root 'deploy/azure/main.bicep'
}

Describe 'main.bicep: both staging numbers follow the load-test flag' {
    It 'MAX_REPLICAS equals maxReplicas with the flag <Flag> (<Copies>)' -ForEach @(
        @{ Flag = $true; Copies = '3' }
        @{ Flag = $false; Copies = '1' }
    ) {
        $m = [regex]::Match((Get-Content $script:Bicep -Raw), 'maxReplicas:\s*stagingLoadTestSize\s*\?\s*(\d+)\s*:\s*(\d+)')
        $m.Success | Should -BeTrue
        $maxReplicas = if ($Flag) { $m.Groups[1].Value } else { $m.Groups[2].Value }
        $maxReplicas | Should -Be $Copies
        (& $script:Parser -BicepPath $script:Bicep -ForStaging -StagingLoadTest $Flag)['MAX_REPLICAS'] | Should -Be $Copies
    }

    It 'throws without the flag rather than keep baseEnv''s value' {
        { & $script:Parser -BicepPath $script:Bicep -ForStaging } | Should -Throw '*MAX_REPLICAS*no -StagingLoadTest*'
    }

    It 'throws on any other conditional form, even with the flag' {
        $fixture = Join-Path $TestDrive 'other.bicep'
        Set-Content $fixture @'
var baseEnv = [
  { name: 'MAX_REPLICAS', value: '1' }
]
var stagingEnvOverrides = [
  { name: 'MAX_REPLICAS', value: someOtherFlag ? '3' : '1' }
]
'@
        { & $script:Parser -BicepPath $fixture -ForStaging -StagingLoadTest $true } | Should -Throw '*cannot be resolved*'
    }
}

Describe 'Get-StagingLoadTestFlag.ps1' {
    BeforeAll {
        function global:az { $global:LASTEXITCODE = $global:T3717Exit; $global:T3717Max }
    }
    AfterAll {
        Remove-Item Function:\az
        Remove-Variable T3717Exit, T3717Max -Scope Global -ErrorAction SilentlyContinue
    }

    It 'maxReplicas <Max> means load test = <Expected>' -ForEach @(
        @{ Max = '3'; Expected = $true }
        @{ Max = '1'; Expected = $false }
    ) {
        $global:T3717Exit = 0; $global:T3717Max = $Max
        & $script:FlagScript | Should -Be $Expected
    }

    It 'fails on maxReplicas ''<Max>'' with az exit <Exit>' -ForEach @(
        @{ Max = '2'; Exit = 0 }
        @{ Max = ''; Exit = 0 }
        @{ Max = '1'; Exit = 1 }
    ) {
        $global:T3717Exit = $Exit; $global:T3717Max = $Max
        { & $script:FlagScript } | Should -Throw '*t/3717*'
    }
}

Describe 'Sync-StagingEnv.ps1 keeps a load test''s MAX_REPLICAS' {
    BeforeAll {
        $script:Sync = Join-Path $script:Root 'operations/devops/Sync-StagingEnv.ps1'
        $script:SavedAppId = $env:SYNC_GITHUB_APP_ID_STAGING
        $env:SYNC_GITHUB_APP_ID_STAGING = '4242'
    }
    AfterAll { $env:SYNC_GITHUB_APP_ID_STAGING = $script:SavedAppId }

    It 'with load test = <Flag>, a live value of <Live> is corrected to <Expected>' -ForEach @(
        @{ Flag = $true; Live = '1'; Expected = '3' }
        @{ Flag = $false; Live = '3'; Expected = '1' }
    ) {
        $current = Join-Path $TestDrive 'env.json'
        ConvertTo-Json @(@{ name = 'MAX_REPLICAS'; value = $Live }) -AsArray | Set-Content $current
        $out = (pwsh -NoProfile -Command "& '$($script:Sync)' -MockCurrentEnvPath '$current' -StagingLoadTest `$$Flag -DryRun" 2>&1) -join "`n"
        $out | Should -Match "MAX_REPLICAS \(was='$Live', expected='$Expected'\)"
    }
}
